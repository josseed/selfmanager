import type { MessageConnector } from "./types";

/** The connectors available in this installation, by kind. */
export class ConnectorRegistry {
  private byKind = new Map<string, MessageConnector>();

  constructor(connectors: MessageConnector[] = []) {
    for (const c of connectors) {
      if (this.byKind.has(c.info.kind)) throw new Error(`duplicate connector: ${c.info.kind}`);
      this.byKind.set(c.info.kind, c);
    }
  }

  get(kind: string): MessageConnector | undefined {
    return this.byKind.get(kind);
  }

  list(): MessageConnector[] {
    return [...this.byKind.values()];
  }
}
