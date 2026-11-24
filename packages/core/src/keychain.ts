// macOS Keychain access through Security.framework via bun:ffi (works from the
// `bun build --compile` binary, no native deps). Secrets travel only in process
// memory: never argv, env or logs.
// Two rules that avoid hard-to-find segfaults:
//  - CF object handles are u64/bigint, never `ptr` (a JS number). Short CFStrings are tagged
//    pointers (e.g. 0xAAAA...), above 2^53, so a number silently corrupts them.
//  - Buffers go to FFI as arguments (Bun keeps them alive for the call), not as ptr(buf).
import { dlopen, FFIType, read, toArrayBuffer } from "bun:ffi";

const { ptr: P, u64: H, i32: I32, i64: I64, u32: U32 } = FFIType; // H = CF object handle
const FW = "/System/Library/Frameworks";
const RTLD_DEFAULT = BigInt.asUintN(64, -2n); // pseudo-handle: search all loaded images
const errSecItemNotFound = -25300;
const errSecDuplicateItem = -25299;
const kCFStringEncodingUTF8 = 0x08000100;

// FFI pointers are untyped (bun's Pointer brand only gets in the way).
type Fn = (...a: any[]) => any;

// Lazy: importing this file on non-macOS never touches the frameworks.
let lib: ReturnType<typeof load> | undefined;
function load() {
  const sec = dlopen(`${FW}/Security.framework/Security`, {
    SecItemAdd: { args: [H, P], returns: I32 },
    SecItemCopyMatching: { args: [H, P], returns: I32 },
    SecItemUpdate: { args: [H, H], returns: I32 },
    SecItemDelete: { args: [H], returns: I32 },
  }).symbols as unknown as Record<string, Fn>;
  const cf = dlopen(`${FW}/CoreFoundation.framework/CoreFoundation`, {
    CFDictionaryCreate: { args: [H, P, P, I64, P, P], returns: H },
    CFStringCreateWithCString: { args: [H, P, U32], returns: H },
    CFDataCreate: { args: [H, P, I64], returns: H },
    CFDataGetLength: { args: [H], returns: I64 },
    CFDataGetBytePtr: { args: [H], returns: P },
    CFRelease: { args: [H], returns: FFIType.void },
  }).symbols as unknown as Record<string, Fn>;
  // Both frameworks are loaded, so dlsym(RTLD_DEFAULT = -2) can resolve their globals.
  const dlsym = (dlopen("/usr/lib/libSystem.B.dylib", { dlsym: { args: [FFIType.u64, P], returns: P } }).symbols as unknown as Record<string, Fn>).dlsym;
  const addr = (name: string) => {
    const a = dlsym(RTLD_DEFAULT, Buffer.from(name + "\0"));
    if (!a) throw new Error(`Símbolo del sistema no encontrado: ${name}`);
    return a;
  };
  // kSec* / kCFBooleanTrue are `CFTypeRef` globals: dlsym returns the variable's address, so deref.
  const k = (name: string) => read.u64(addr(name));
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
    fn: (l: NonNullable<typeof lib>, mk: (extra?: [bigint, bigint][], identity?: boolean) => bigint, data: (v: string) => bigint) => T,
  ): T {
    const l = (lib ??= load());
    const owned: bigint[] = [];
    const track = (o: bigint | null, what: string) => {
      if (!o) throw new Error(`No se pudo crear ${what}`);
      owned.push(o);
      return o;
    };
    try {
      const str = (s: string) =>
        track(l.cf.CFStringCreateWithCString(0n, Buffer.from(s + "\0"), kCFStringEncodingUTF8), "CFString");
      const base: [bigint, bigint][] = [[l.kClass, l.kGeneric], [l.kService, str(service)], [l.kAccount, str(account)]];
      // Dictionary = identity attributes of the item + `extra` entries.
      const mk = (extra: [bigint, bigint][] = [], identity = true) => {
        const pairs = identity ? [...base, ...extra] : extra;
        const keys = new BigUint64Array(pairs.map(([key]) => key));
        const vals = new BigUint64Array(pairs.map(([, v]) => v));
        return track(l.cf.CFDictionaryCreate(0n, keys, vals, pairs.length, l.keyCbs, l.valCbs), "CFDictionary");
      };
      const data = (v: string) => {
        const bytes = Buffer.from(v, "utf8");
        const d = l.cf.CFDataCreate(0n, bytes, bytes.length); // copies the bytes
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
        const st = l.sec.SecItemCopyMatching(mk([[l.kReturnData, l.kTrue], [l.kLimit, l.kLimitOne]]), out);
        if (st === errSecItemNotFound) return null;
        if (st !== 0) throw new Error(`Error del Llavero (${st})`);
        const d = out[0]; // returned CFData is +1: we release it
        try {
          const bytes = new Uint8Array(toArrayBuffer(l.cf.CFDataGetBytePtr(d), 0, Number(l.cf.CFDataGetLength(d))));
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
