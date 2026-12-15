import type { GitHubInstallationClient } from '../../../core/github-app.ts';
import { CompanionEvidenceIncomplete, CompanionRequestLimit, EvidenceScanPending, type CompanionRequestBudget } from './companion-budget.ts';

const MAX_AGE_MS = 3 * 60 * 1_000;
// Leave space in the SQLite-backed DO value for its serialization overhead.
const MAX_CHECKPOINT_BYTES = 1_000_000;

type Page = { data: unknown; link: string | null };
type PageResult<T> = { data: T; link: string | null };

export interface EvidenceScanState {
  revision: string;
  expiresAt: number;
  pages: Record<string, Page>;
  // null: collecting. Otherwise, re-read each page and compare its evidence.
  verified: string[] | null;
}

export interface EvidenceScanStore {
  generation: string;
  load(): Promise<EvidenceScanState | undefined>;
  save(state: EvidenceScanState): Promise<void>;
  clear(): Promise<void>;
}

export class EvidenceScan {
  readonly resumed: boolean;
  private readonly store: EvidenceScanStore;
  private readonly budget: CompanionRequestBudget;
  private readonly state: EvidenceScanState;
  private readonly visited = new Set<string>();
  private readonly verified: Set<string> | null;
  private changed = false;

  private constructor(
    store: EvidenceScanStore,
    budget: CompanionRequestBudget,
    state: EvidenceScanState,
    resumed: boolean,
  ) {
    this.store = store;
    this.budget = budget;
    this.state = state;
    this.resumed = resumed;
    this.verified = state.verified === null ? null : new Set(state.verified);
  }

  static async open(store: EvidenceScanStore, budget: CompanionRequestBudget, revision: string): Promise<EvidenceScan> {
    const now = Date.now();
    const saved = await store.load();
    if (saved?.revision === revision && saved.expiresAt > now) {
      return new EvidenceScan(store, budget, saved, true);
    }
    if (saved) await store.clear();
    return new EvidenceScan(store, budget, {
      revision, expiresAt: now + MAX_AGE_MS, pages: {}, verified: null,
    }, false);
  }

  pageClient(
    client: Pick<GitHubInstallationClient, 'jsonPage'>,
    project: (operation: string, data: unknown) => unknown,
  ): Pick<GitHubInstallationClient, 'jsonPage'> {
    return {
      jsonPage: async <T>(path: string, operation: string, init?: RequestInit) =>
        await this.readPage<T>(path, async () => {
          const { data, link } = await client.jsonPage<unknown>(path, operation, init);
          const next = /rel="next"/u.test(link ?? '') ? 'rel="next"' : '';
          return { data: project(operation, data), link: link === null ? null : next };
        }),
    };
  }

  async readThreadPage<T>(page: number, read: () => Promise<T>): Promise<T> {
    return (await this.readPage<T>(`thread:${page}`, async () => ({ data: await read(), link: null }))).data;
  }

  async collect<T>(read: () => Promise<T>): Promise<T> {
    try {
      const completed = await read();
      this.finish();
      return completed;
    } catch (error) {
      if (!(error instanceof CompanionEvidenceIncomplete) && !(error instanceof CompanionRequestLimit)) await this.pause();
      throw error;
    }
  }

  private async readPage<T>(key: string, read: () => Promise<Page>): Promise<PageResult<T>> {
    this.visited.add(key);
    const saved = this.state.pages[key];
    if (this.verified && !saved) {
      this.changed = true;
      throw new EvidenceScanPending();
    }
    if (saved && (!this.verified || this.verified.has(key))) return saved as PageResult<T>;
    if (!this.budget.canReadEvidencePage()) throw new EvidenceScanPending();
    const current = await read();
    if (this.verified) {
      if (JSON.stringify(saved) !== JSON.stringify(current)) {
        this.changed = true;
        throw new EvidenceScanPending();
      }
      this.verified.add(key);
    } else {
      this.state.pages[key] = current;
    }
    return current as PageResult<T>;
  }

  private async pause(): Promise<void> {
    if (this.changed || this.state.expiresAt <= Date.now()) {
      await this.store.clear();
      return;
    }
    if (this.verified) this.state.verified = [...this.verified];
    if (new TextEncoder().encode(JSON.stringify(this.state)).length > MAX_CHECKPOINT_BYTES) {
      await this.store.clear();
      throw new CompanionEvidenceIncomplete('evidence_checkpoint_size');
    }
    await this.store.save(this.state);
  }

  private finish(): void {
    if (!this.resumed) return;
    if (this.verified) {
      // Shortened page chains and unavailable thread evidence cannot use an old snapshot.
      if (this.visited.size !== Object.keys(this.state.pages).length ||
          this.verified.size !== this.visited.size || this.state.expiresAt <= Date.now()) {
        this.changed = true;
        throw new EvidenceScanPending();
      }
      return;
    }
    for (const key of Object.keys(this.state.pages)) {
      if (!this.visited.has(key)) delete this.state.pages[key];
    }
    this.state.verified = [];
    throw new EvidenceScanPending();
  }
}
