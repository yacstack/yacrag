/**
 * Backend-neutral types of the RAG store. Code outside db-rag only sees these, never a driver type, so a second
 * backend (SQLite for yacRag Local) can plug in behind the same interfaces.
 */

declare const ragTxBrand: unique symbol;

/** An open transaction of the RAG backend. Opaque: only the backend that created it can use it. */
export type RagTx = { readonly [ragTxBrand]: true };

/** The lock that keeps one sync run per connector (FR-CON-14). Held until `release()`. */
export interface SyncLock {
  release(): Promise<void>;
}

/** The public members of a class: the contract a second implementation has to meet. */
export type PublicOf<T> = { [K in keyof T]: T[K] };
