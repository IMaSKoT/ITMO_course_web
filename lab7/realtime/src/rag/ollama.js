import {HttpError} from "../http.js";
import {CHAT_MODEL, EMBEDDING_MODEL, OLLAMA_URL} from "./config.js";
import {request} from "./request.js";

export async function embed(texts) {
    const data = await request(OLLAMA_URL + "/api/embed", "Ollama", {
        method: "POST", timeout: 120000, allowNotFound: true,
        body: {model: EMBEDDING_MODEL, input: texts, truncate: false},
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

export async function chat(system, input, format) {
    const data = await request(OLLAMA_URL + "/api/chat", "Ollama", {
        method: "POST", timeout: 180000, allowNotFound: true,
        body: {
            model: CHAT_MODEL, stream: false, format,
            options: {temperature: 0, num_ctx: 8192, num_predict: 1200},
            messages: [{role: "system", content: system}, {role: "user", content: JSON.stringify(input)}],
        },
    });
    if (!data) {
        throw new HttpError(503, "Языковая модель ещё не загружена в Ollama");
    }
    try {
        return JSON.parse(data.message?.content);
    } catch {
        throw new HttpError(502, "Не удалось разобрать ответ модели");
    }
}
