import type { MasterConfig, MasterRegistryConfig } from "../config/master-config.js";

export class MasterRegistry {
  readonly #masters: ReadonlyMap<string, MasterConfig>;

  constructor(config: MasterRegistryConfig) {
    this.#masters = new Map(
      config.masters.map((master) => [master.id, master] as const)
    );
  }

  get(id: string): MasterConfig | undefined {
    const master = this.#masters.get(id);
    return master?.enabled ? master : undefined;
  }

  listEnabled(): readonly MasterConfig[] {
    return Object.freeze(
      [...this.#masters.values()].filter((master) => master.enabled)
    );
  }

  has(id: string): boolean {
    return this.#masters.has(id);
  }
}
