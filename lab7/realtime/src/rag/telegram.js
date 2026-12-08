import {readFile, stat} from "node:fs/promises";
import {isMainThread, parentPort, Worker, workerData} from "node:worker_threads";
import {HttpError} from "../http.js";

const CHAT_NAME = "ВЯЗЬМА БАРАХОЛКА";
const MAX_FILE_SIZE = 64 * 1024 * 1024;
const MAX_CHUNK_LENGTH = 850;
const MIN_BREAK_LENGTH = 425;
const MAX_PARENT_LENGTH = 300;

function getText(value) {
    if (typeof value === "string") {
        return value;
    }
    if (!Array.isArray(value)) {
        return "";
    }
    return value.map(part => typeof part === "string" ? part : part?.text ?? "").join("");
}

function splitText(text) {
    let remaining = text.trim();
    const parts = [];
    while (remaining.length > MAX_CHUNK_LENGTH) {
        const head = remaining.slice(0, MAX_CHUNK_LENGTH);
        const paragraph = head.lastIndexOf("\n");
        const space = head.lastIndexOf(" ");
        let end = paragraph >= MIN_BREAK_LENGTH ? paragraph : space;
        if (end < MIN_BREAK_LENGTH) {
            end = MAX_CHUNK_LENGTH;
            const last = remaining.charCodeAt(end - 1);
            if (last >= 0xd800 && last <= 0xdbff) {
                end--;
            }
        }
        parts.push(remaining.slice(0, end).trimEnd());
        remaining = remaining.slice(end).trimStart();
    }
    if (remaining) {
        parts.push(remaining);
    }
    return parts;
}

function getSources(primary, parent) {
    if (!parent || parent.id === primary.id) {
        return [primary];
    }
    return [primary, {...parent, text: parent.text.slice(0, MAX_PARENT_LENGTH).trimEnd()}];
}

export function buildCorpus(data, {from = "", to = ""} = {}) {
    if (typeof data?.name !== "string" || data.name.trim() !== CHAT_NAME || !Array.isArray(data.messages)) {
        throw new HttpError(422, "Ожидается JSON-экспорт чата «ВЯЗЬМА БАРАХОЛКА»");
    }
    const messages = new Map();
    let fromDate = "";
    let toDate = "";
    let messageCount = 0;
    for (const message of data.messages) {
        const date = typeof message?.date === "string" ? message.date.slice(0, 10) : "";
        if (!date || (from && date < from) || (to && date > to)) {
            continue;
        }
        messageCount++;
        if (!fromDate || date < fromDate) {
            fromDate = date;
        }
        if (date > toDate) {
            toDate = date;
        }
        if (message.type !== "message" || !Number.isSafeInteger(message.id) || message.id < 1
            || messages.has(message.id)) {
            continue;
        }
        const text = getText(message.text).trim();
        if (!/[\p{L}\p{N}]/u.test(text)) {
            continue;
        }
        const author = typeof message.from === "string" ? message.from.trim() : "";
        messages.set(message.id, {
            source: {id: message.id, author: author || null, date: message.date, text},
            parentId: message.reply_to_message_id,
        });
    }
    const fragments = [];
    for (const {source, parentId} of messages.values()) {
        const parent = messages.get(parentId)?.source;
        for (const text of splitText(source.text)) {
            const sources = getSources({...source, text}, parent);
            const context = sources.map(item => item.text.replace(/\s+/gu, " ")).join("\n");
            fragments.push({context, sources});
        }
    }
    return {fragments, messageCount, textCount: messages.size, fromDate, toDate};
}

async function readExport({filename, range}) {
    let text;
    try {
        const file = await stat(filename);
        if (!file.isFile()) {
            return {error: "Файл result.json для индексации не найден"};
        }
        if (file.size > MAX_FILE_SIZE) {
            return {error: "Файл result.json должен быть не больше 64 МБ"};
        }
        text = await readFile(filename, "utf-8");
    } catch (err) {
        return {error: err.code === "ENOENT"
            ? "Файл result.json для индексации не найден"
            : "Не удалось прочитать файл result.json"};
    }
    let data;
    try {
        data = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch {
        return {error: "Файл result.json содержит некорректный JSON"};
    }
    try {
        return buildCorpus(data, range);
    } catch (err) {
        if (err instanceof HttpError) {
            return {error: err.message};
        }
        throw err;
    }
}

export function loadCorpus(filename, range) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), {workerData: {filename, range}});
        worker.once("message", result => {
            if (result.error) {
                reject(new HttpError(422, result.error));
            } else {
                resolve(result);
            }
        });
        worker.once("error", reject);
        worker.once("exit", () => reject(new Error("Чтение экспорта Telegram прервано")));
    });
}

if (!isMainThread) {
    parentPort.postMessage(await readExport(workerData));
}
