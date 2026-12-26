import type { Category, TxType } from "../types";
import type { DraftEntry } from "./household";

export type AIProvider = "ollama" | "lmstudio";
export type AISuggestion = { type: TxType | ""; categoryId: string };
export type DownloadState = {state:"idle"|"running"|"done"|"error"|"cancelled";model:string;status:string;completed:number;total:number};
export type LocalAI = {
  plan: (input:{provider:AIProvider;model:string;message:string;context:unknown})=>Promise<unknown>;
  setup: (action:"download-ollama"|"download-lmstudio"|"open-ollama")=>Promise<void>;
  pull: (model:"qwen3:8b"|"qwen3:4b")=>Promise<DownloadState>;
  downloadStatus:()=>Promise<DownloadState>;
  cancelPull:()=>Promise<DownloadState>;
  listModels: (provider: AIProvider) => Promise<string[]>;
  interpret: (input: {
    provider: AIProvider;
    model: string;
    message: string;
    categories: Pick<Category, "id" | "name" | "type">[];
  }) => Promise<AISuggestion>;
};
declare global {
  interface Window { contaPlusLocalAI?: LocalAI }
}
/** AI may propose classification. Never modify amounts, account IDs, dates, or payment terms. */
export function applyAISuggestion(draft: DraftEntry, suggestion: AISuggestion, categories: Category[]): DraftEntry {
  const type = draft.type || suggestion.type;
  if (!["expense", "income", "transfer"].includes(type) || (draft.plan && type !== "expense")) return draft;
  const category = categories.find(c => c.id === suggestion.categoryId && c.type === type);
  const next = {...draft, type, categoryId: category?.id || draft.categoryId};
  if (type !== draft.type) {
    next.warning = [draft.warning, "La IA propone el tipo; compruébalo"].filter(Boolean).join(" · ");
  }
  return next;
}
