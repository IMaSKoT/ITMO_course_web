import {HttpError} from "../http.js";
import {CHAT_MODEL, EMBEDDING_MODEL, OLLAMA_URL} from "./config.js";
import {request} from "./request.js";
import {CHAT_CONTEXT, checkEmbeddingInputs, EMBED_CONTEXT, MAX_ANSWER_TOKENS} from "./tokens.js";

export async function embed(texts) {
    checkEmbeddingInputs(texts);
    const data = await request(OLLAMA_URL + "/api/embed", "Ollama", {
        method: "POST", timeout: 120000, allowNotFound: true,
        body: {model: EMBEDDING_MODEL, input: texts, truncate: false, options: {num_ctx: EMBED_CONTEXT}},
    });
    if (!data) {
        throw new HttpError(503, "Модель эмбеддингов ещё не загружена в Ollama");
    }
    const vectors = data.embeddings;
    const size = vectors?.[0]?.length;
    if (!Array.isArray(vectors) || vectors.length !== texts.length || !size
        || !vectors.every(vector => Array.isArray(vector) && vector.length === size && vector.every(Number.isFinite))) {
        throw new HttpError(502, "Ollama вернул некорректные эмбеддинги");
    }
    return vectors;
}

export async function chat(system, content, format, timeout = 180000) {
    const data = await request(OLLAMA_URL + "/api/chat", "Ollama", {
        method: "POST", timeout, allowNotFound: true,
        body: {
            model: CHAT_MODEL, stream: false, format, truncate: false, shift: false,
            options: {temperature: 0, num_ctx: CHAT_CONTEXT, num_predict: MAX_ANSWER_TOKENS},
            messages: [{role: "system", content: system}, {role: "user", content}],
        },
    });
    if (!data) {
        throw new HttpError(503, "Языковая модель ещё не загружена в Ollama");
    }
    if (data.done_reason === "length") {
        throw new HttpError(502, "Модель исчерпала лимит токенов ответа. Уточните вопрос.");
    }
    try {
        return JSON.parse(data.message?.content);
    } catch {
        throw new HttpError(502, "Не удалось разобрать ответ модели");
    }
}
