import path from "node:path";
import {createHash} from "node:crypto";
import {DATA_DIR} from "../config.js";

export const EXPORT_FILE = process.env.RAG_EXPORT_FILE ?? path.join("data", "telegram", "result.json");
export const JOB_FILE = path.join(DATA_DIR, "rag-job.json");
export const QDRANT_URL = process.env.QDRANT_URL ?? "http://localhost:6333";
export const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
export const EMBEDDING_MODEL = process.env.RAG_EMBEDDING_MODEL || "qwen3-embedding:0.6b";
export const CHAT_MODEL = process.env.RAG_CHAT_MODEL || "qwen3:4b-instruct";
export const COLLECTION_ALIAS = "telegram-" + createHash("sha256").update(EMBEDDING_MODEL).digest("hex").slice(0, 12);
