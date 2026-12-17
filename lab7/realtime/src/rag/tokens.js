import {fromPreTrained} from "@lenml/tokenizer-qwen3";
import {HttpError} from "../http.js";

const tokenizer = fromPreTrained();
const MAX_QUESTION_TOKENS = 1024;
export const EMBED_CONTEXT = 4096;
export const CHAT_CONTEXT = 8192;
export const MAX_ANSWER_TOKENS = 1200;
// Оставляем запас на различия между локальным шаблоном и сборкой Ollama.
const CHAT_INPUT_LIMIT = CHAT_CONTEXT - MAX_ANSWER_TOKENS - 64;

export function countTokens(text) {
    return tokenizer.encode(text, {add_special_tokens: false}).length;
}

export function checkQuestion(question) {
    const count = countTokens(question);
    if (count > MAX_QUESTION_TOKENS) {
        throw new HttpError(422, `Сократите вопрос. Токенов Qwen3 — ${count}, максимум — ${MAX_QUESTION_TOKENS}.`);
    }
    return count;
}

export function checkEmbeddingInputs(texts) {
    for (const text of texts) {
        // Qwen3 Embedding добавляет завершающий токен к каждому входу отдельно.
        if (countTokens(text) + 1 > EMBED_CONTEXT) {
            throw new HttpError(422, `Текст для эмбеддера превышает лимит в ${EMBED_CONTEXT} токенов`);
        }
    }
}

export function chatTokens(system, content) {
    // Шаблон Ollama qwen3:4b-instruct для двух сообщений без инструментов.
    return countTokens(`<|im_start|>system\n${system}\n\n<|im_end|>\n`
        + `<|im_start|>user\n${content}<|im_end|>\n<|im_start|>assistant\n`);
}

export function prepareChat(system, question, candidates) {
    const sources = [...candidates.values()].map(({id, date, excerpts}) => ({
        id, date: date.slice(0, 10).split("-").reverse().join("."), excerpts,
    }));
    const serialize = items => JSON.stringify({question, sources: items});
    const full = serialize(sources);
    if (chatTokens(system, full) <= CHAT_INPUT_LIMIT) {
        return {content: full, selected: candidates};
    }

    // Сохраняем приоритет поиска. После слишком длинного объявления может поместиться короткое.
    const kept = [];
    const selected = new Map();
    for (const source of sources) {
        if (chatTokens(system, serialize([...kept, source])) <= CHAT_INPUT_LIMIT) {
            kept.push(source);
            selected.set(source.id, candidates.get(source.id));
        }
    }
    if (!kept.length) {
        throw new HttpError(422, "В контекст модели не помещается ни один источник. Сократите вопрос.");
    }
    return {content: serialize(kept), selected};
}
