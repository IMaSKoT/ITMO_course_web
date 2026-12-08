import {randomUUID} from "node:crypto";
import {readFile, rename, writeFile} from "node:fs/promises";
import {HttpError} from "../http.js";
import {broadcast} from "../webrtc.js";
import {EXPORT_FILE, JOB_FILE} from "./config.js";
import {embed} from "./ollama.js";
import {activeCollection, createCollection, deleteCollection, publishCollection, storePoints} from "./qdrant.js";
import {loadCorpus} from "./telegram.js";

const BATCH_SIZE = 24;
const TEMP_FILE = JOB_FILE + ".tmp";

let latestJob = null;
let queueing = false;

function isPending(job) {
    return job?.status === "queued" || job?.status === "running";
}

export function isIndexing() {
    return isPending(latestJob);
}

function collectionName(job) {
    return "telegram-index-" + job.id;
}

async function saveJob(job) {
    await writeFile(TEMP_FILE, JSON.stringify(job), {flush: true});
    await rename(TEMP_FILE, JOB_FILE);
    latestJob = job;
    broadcast({type: "rag-progress", job});
    return job;
}

function updateJob(changes) {
    return saveJob({...latestJob, ...changes, revision: latestJob.revision + 1});
}

function completeJob() {
    return updateJob({status: "completed", stage: "completed"});
}

async function reportFailure(error) {
    const changes = {
        status: "failed", stage: "failed",
        message: error instanceof HttpError ? error.message : "Индексация прервана, попробуйте ещё раз",
    };
    try {
        await updateJob(changes);
    } catch (err) {
        console.error("RAG: не удалось записать состояние задачи", err.code ?? err.name);
        latestJob = {...latestJob, ...changes, revision: latestJob.revision + 1};
        broadcast({type: "rag-progress", job: latestJob});
    }
}

async function removeCollection(name) {
    try {
        await deleteCollection(name);
    } catch {
        console.warn("RAG: не удалось удалить старую коллекцию", name);
    }
}

async function recoverJob(error) {
    const name = collectionName(latestJob);
    if (latestJob.stage === "indexing" || latestJob.stage === "publishing") {
        let active;
        try {
            active = await activeCollection();
        } catch {
            await reportFailure(error);
            return;
        }
        if (active === name) {
            try {
                await completeJob();
            } catch {
                await reportFailure(error);
            }
            return;
        }
        await removeCollection(name);
    }
    if (!(error instanceof HttpError)) {
        console.error("RAG: ошибка индексации", error.code ?? error.name);
    }
    await reportFailure(error);
}

async function runJob(job) {
    const name = collectionName(job);
    try {
        await updateJob({status: "running", stage: "preparing"});
        const {fragments, ...stats} = await loadCorpus(EXPORT_FILE, job.range);
        if (fragments.length === 0) {
            throw new HttpError(422, "В выгрузке за выбранный период нет сообщений с текстом");
        }
        await updateJob({stage: "indexing", total: fragments.length, ...stats});
        for (let offset = 0; offset < fragments.length; offset += BATCH_SIZE) {
            const batch = fragments.slice(offset, offset + BATCH_SIZE);
            const vectors = await embed(batch.map(fragment => fragment.context));
            if (offset === 0) {
                await createCollection(name, vectors[0].length);
            }
            await storePoints(name, batch.map((fragment, index) => ({
                id: offset + index + 1, vector: vectors[index], payload: {sources: fragment.sources},
            })));
            await updateJob({processed: offset + batch.length});
        }
        await updateJob({stage: "publishing"});
        const previous = await activeCollection();
        await publishCollection(name, previous);
        await completeJob();
        if (previous) {
            await removeCollection(previous);
        }
    } catch (err) {
        await recoverJob(err);
    }
}

function readDate(value) {
    if (value === undefined || value === "") {
        return "";
    }
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new HttpError(422, "Укажите дату в формате ГГГГ-ММ-ДД");
    }
    const date = new Date(value);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
        throw new HttpError(422, "Укажите существующую дату");
    }
    return value;
}

export async function loadJob() {
    try {
        latestJob = JSON.parse(await readFile(JOB_FILE, "utf-8"));
    } catch (err) {
        if (err.code !== "ENOENT") {
            console.warn("RAG: не удалось прочитать состояние последней задачи");
        }
        return;
    }
    if (isPending(latestJob)) {
        await recoverJob(new HttpError(503, "Индексация прервана перезапуском сервиса"));
    }
}

export async function enqueueJob(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new HttpError(422, "Ожидаются параметры индексации");
    }
    const from = readDate(data.from);
    const to = readDate(data.to);
    if (from && to && from > to) {
        throw new HttpError(422, "Дата начала должна быть раньше даты окончания или совпадать с ней");
    }
    if (queueing || isIndexing()) {
        throw new HttpError(409, "Индексация уже выполняется");
    }
    queueing = true;
    try {
        const job = await saveJob({
            id: randomUUID(), status: "queued", stage: "queued",
            createdAt: Math.max(Date.now(), (latestJob?.createdAt ?? 0) + 1),
            revision: 0, processed: 0, total: null, range: {from, to},
        });
        setImmediate(() => void runJob(job));
        return job;
    } finally {
        queueing = false;
    }
}

export function getJob(id) {
    if (id === "latest") {
        return latestJob;
    }
    if (id !== latestJob?.id) {
        throw new HttpError(404, "Задача индексации не найдена");
    }
    return latestJob;
}
