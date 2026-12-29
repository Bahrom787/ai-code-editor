export type User = {
  id: string;
  email: string;
  name: string;
  settings: { theme?: "light" | "dark" | "system"; default_model?: string; font_size?: number; autosave?: boolean };
  created_at: string;
};

export type Project = {
  id: string;
  name: string;
  description: string;
  runtime: "python" | "node" | "bash";
  github_repo: string | null;
  github_branch: string | null;
  created_at: string;
  updated_at: string;
  file_count: number;
};

export type FileMeta = { id: string; path: string; is_dir: boolean; version: number; size: number; updated_at: string };
export type FileFull = FileMeta & { content: string };

export type AIProvider = "openrouter" | "ollama" | "lmstudio" | "magnitude";
export type ModelInfo = {
  id: string;
  provider: AIProvider;
  name: string;
  available: boolean;
  context_length: number | null;
  /** null: the server does not say. */
  loaded: boolean | null;
  /** Runs on a server of the user, not on the internet. */
  local: boolean;
};
/** Figures of one answer. What the server did not give and could not be measured is missing. */
export type AnswerStats = {
  ttft_ms?: number;
  total_ms?: number;
  queued_ms?: number;
  input_tokens?: number;
  output_tokens?: number;
  /** false: the counts are estimates. */
  tokens_counted?: boolean;
  tokens_per_second?: number;
  server_tokens_per_second?: number;
  context_window?: number;
  context_used?: number;
};
export type ModelsResponse = { models: ModelInfo[]; default: string | null; providers: Record<string, { configured: boolean; error: string | null }> };

export type ChatSession = { id: string; title: string; created_at: string; updated_at: string };
export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  model: string | null;
  meta: { error?: string | null; context_files?: string[]; mode?: string; active_path?: string; notices?: string[]; stats?: AnswerStats };
  created_at: string;
};
export type AIMode = "chat" | "explain" | "refactor" | "fix" | "generate" | "tests";

export type SearchHit = { path: string; line: number; text: string };
export type Repo = { full_name: string; private: boolean; default_branch: string; description: string; updated_at: string; html_url: string };
export type GitHubStatus = { connected: boolean; login: string | null; oauth_available: boolean };
