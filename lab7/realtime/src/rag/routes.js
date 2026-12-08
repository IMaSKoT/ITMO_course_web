import {HttpError, parseJson, readBody, sendJson} from "../http.js";
import {answerQuestion} from "./answer.js";
import {enqueueJob, getJob, isIndexing} from "./jobs.js";

const MAX_BODY_SIZE = 8 * 1024;
let questions = 0;

export async function routeRag(req, res, url, user) {
    const route = `${req.method} ${url.pathname}`;
    if (route === "POST /rag/questions") {
        if (questions >= 2) {
            throw new HttpError(503, "Сервис сейчас отвечает на другие вопросы, попробуйте позже");
        }
        questions++;
        try {
            const data = parseJson(await readBody(req, MAX_BODY_SIZE));
            sendJson(res, 200, await answerQuestion(data?.question, isIndexing()));
        } finally {
            questions--;
        }
        return;
    }
    if (user.role !== "ADMIN") {
        throw new HttpError(403, "Недостаточно прав для этой операции");
    }
    if (route === "POST /rag/jobs") {
        const data = parseJson(await readBody(req, MAX_BODY_SIZE));
        sendJson(res, 202, await enqueueJob(data));
        return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/rag/jobs/")) {
        sendJson(res, 200, getJob(url.pathname.slice("/rag/jobs/".length)));
        return;
    }
    throw new HttpError(404, "Данные не найдены");
}
