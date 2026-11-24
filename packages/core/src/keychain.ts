// macOS Keychain access through Security.framework via bun:ffi (works from the
// `bun build --compile` binary, no native deps). Secrets travel only in process
// memory: never argv, env or logs.
import { dlopen, FFIType, ptr, read, toArrayBuffer } from "bun:ffi";

const { ptr: P, i32: I32, i64: I64, u32: U32 } = FFIType;
const FW = "/System/Library/Frameworks";
const RTLD_DEFAULT = BigInt.asUintN(64, -2n); // pseudo-handle: search all loaded images
const errSecItemNotFound = -25300;
const errSecDuplicateItem = -25299;
const kCFStringEncodingUTF8 = 0x08000100;

// FFI pointers are plain numbers here; bun's Pointer brand only gets in the way.
type Fn = (...a: any[]) => any;

// Lazy: importing this file on non-macOS never touches the frameworks.
let lib: ReturnType<typeof load> | undefined;
function load() {
  const sec = dlopen(`${FW}/Security.framework/Security`, {
    SecItemAdd: { args: [P, P], returns: I32 },
    SecItemCopyMatching: { args: [P, P], returns: I32 },
    SecItemUpdate: { args: [P, P], returns: I32 },
    SecItemDelete: { args: [P], returns: I32 },
  }).symbols as unknown as Record<string, Fn>;
  const cf = dlopen(`${FW}/CoreFoundation.framework/CoreFoundation`, {
    CFDictionaryCreate: { args: [P, P, P, I64, P, P], returns: P },
    CFStringCreateWithCString: { args: [P, P, U32], returns: P },
    CFDataCreate: { args: [P, P, I64], returns: P },
    CFDataGetLength: { args: [P], returns: I64 },
    CFDataGetBytePtr: { args: [P], returns: P },
    CFRelease: { args: [P], returns: FFIType.void },
  }).symbols as unknown as Record<string, Fn>;
  // Both frameworks are loaded, so dlsym(RTLD_DEFAULT = -2) can resolve their globals.
  const dlsym = (dlopen("/usr/lib/libSystem.B.dylib", { dlsym: { args: [FFIType.u64, P], returns: P } }).symbols as unknown as Record<string, Fn>).dlsym;
  const addr = (name: string) => {
    const a = dlsym(RTLD_DEFAULT, ptr(Buffer.from(name + "\0")));
    if (!a) throw new Error(`Símbolo del sistema no encontrado: ${name}`);
    return a;
  };
  // kSec* / kCFBooleanTrue are `CFTypeRef` globals: dlsym returns the variable's address, so deref.
  const k = (name: string) => read.ptr(addr(name)) as number;
  return {
    sec, cf,
    kClass: k("kSecClass"), kGeneric: k("kSecClassGenericPassword"),
    kService: k("kSecAttrService"), kAccount: k("kSecAttrAccount"),
    kValueData: k("kSecValueData"), kReturnData: k("kSecReturnData"),
    kLimit: k("kSecMatchLimit"), kLimitOne: k("kSecMatchLimitOne"), kTrue: k("kCFBooleanTrue"),
    // Callback structs are passed by address (not dereferenced).
    keyCbs: addr("kCFTypeDictionaryKeyCallBacks"), valCbs: addr("kCFTypeDictionaryValueCallBacks"),
  };
}

export function createSecrets(service: string) {
  /** Runs `fn` with CF helpers; every object created through them is released afterwards. */
  function withCF<T>(
    account: string,
    fn: (l: NonNullable<typeof lib>, mk: (extra?: [number, number][], identity?: boolean) => number, data: (v: string) => number) => T,
  ): T {
    const l = (lib ??= load());
    const owned: number[] = [];
    const track = (o: number | null, what: string) => {
      if (!o) throw new Error(`No se pudo crear ${what}`);
      owned.push(o);
      return o;
    };
    try {
      const str = (s: string) =>
        track(l.cf.CFStringCreateWithCString(null, ptr(Buffer.from(s + "\0")), kCFStringEncodingUTF8), "CFString");
      const base: [number, number][] = [[l.kClass, l.kGeneric], [l.kService, str(service)], [l.kAccount, str(account)]];
      // Dictionary = identity attributes of the item + `extra` entries.
      const mk = (extra: [number, number][] = [], identity = true) => {
        const pairs = identity ? [...base, ...extra] : extra;
        const keys = new BigUint64Array(pairs.map(([key]) => BigInt(key)));
        const vals = new BigUint64Array(pairs.map(([, v]) => BigInt(v)));
        return track(l.cf.CFDictionaryCreate(null, ptr(keys), ptr(vals), pairs.length, l.keyCbs, l.valCbs), "CFDictionary");
      };
      const data = (v: string) => {
        const bytes = Buffer.from(v, "utf8");
        const d = l.cf.CFDataCreate(null, ptr(bytes), bytes.length); // copies the bytes
        bytes.fill(0); // don't leave our own copy lying around
        return track(d, "CFData");
      };
      return fn(l, mk, data);
    } finally {
      for (const o of owned) l.cf.CFRelease(o);
    }
  }

  return {
    async get(account: string): Promise<string | null> {
      return withCF(account, (l, mk) => {
        const out = new BigUint64Array(1);
        const st = l.sec.SecItemCopyMatching(mk([[l.kReturnData, l.kTrue], [l.kLimit, l.kLimitOne]]), ptr(out));
        if (st === errSecItemNotFound) return null;
        if (st !== 0) throw new Error(`Error del Llavero (${st})`);
        const d = Number(out[0]); // returned CFData is +1: we release it
        try {
          const bytes = new Uint8Array(toArrayBuffer(l.cf.CFDataGetBytePtr(d)!, 0, Number(l.cf.CFDataGetLength(d))));
          return new TextDecoder().decode(bytes);
        } finally {
          l.cf.CFRelease(d);
        }
      });
    },
    async set(account: string, value: string): Promise<void> {
      withCF(account, (l, mk, data) => {
        const v = data(value);
        let st = l.sec.SecItemAdd(mk([[l.kValueData, v]]), null);
        if (st === errSecDuplicateItem) {
          // Query = identity only; attributes to update = the new value.
          st = l.sec.SecItemUpdate(mk(), mk([[l.kValueData, v]], false));
        }
        if (st !== 0) throw new Error(`No se pudo guardar en el Llavero (${st})`);
      });
    },
    async remove(account: string): Promise<void> {
      withCF(account, (l, mk) => {
        const st = l.sec.SecItemDelete(mk());
        if (st !== 0 && st !== errSecItemNotFound) throw new Error(`Error del Llavero (${st})`);
      });
    },
  };
}

export const secrets = createSecrets("dev.selfmanager");
