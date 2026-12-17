import assert from "node:assert/strict";
import test from "node:test";
import {answerQuestion} from "../src/rag/answer.js";
import {COLLECTION_ALIAS} from "../src/rag/config.js";
import {chat, embed} from "../src/rag/ollama.js";
import {chatTokens, checkQuestion, countTokens, prepareChat} from "../src/rag/tokens.js";

test("Qwen3 считает токены, включая пробелы, цифры и разметку ролей", () => {
    assert.equal(countTokens("Цена 999 рублей"), 7);
    assert.equal(countTokens("a".repeat(600)), 75);
    assert.equal(countTokens("а".repeat(600)), 600);
    assert.equal(countTokens("⚿".repeat(600)), 1200);
    assert.equal(chatTokens("Правила", "{}"), 17);
});

test("1024 токена допустимы, 1025 отклоняются до поиска и обращения к моделям", async t => {
    const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("Неожиданный запрос"));
    const limit = "⚿".repeat(512);
    assert.equal(checkQuestion(limit), 1024);
    await assert.rejects(answerQuestion(limit + "1"), {status: 422, message: /1025.*1024/});
    await assert.rejects(answerQuestion("a".repeat(601)), {status: 422, message: /600 символов/});
    assert.equal(fetch.mock.callCount(), 0);
});

test("каждый текст пакета получает своё окно эмбеддера с местом под EOS", async t => {
    const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
        const body = JSON.parse(options.body);
        assert.equal(body.options.num_ctx, 4096);
        assert.equal(body.truncate, false);
        return Response.json({embeddings: body.input.map(() => [1, 0])});
    });
    const limit = "1".repeat(4095);
    assert.equal((await embed([limit, limit])).length, 2);
    await assert.rejects(embed(["короткий текст", limit + "1"]), {status: 422, message: /4096/});
    assert.equal(fetch.mock.callCount(), 1);
});

test("граница окна учитывает system, роли, сериализованный JSON, резерв и ответ", () => {
    const candidates = new Map([[1, {id: 1, date: "2026-12-01", excerpts: ['Цена "999"\nрублей']}]]);
    const {content} = prepareChat("1", "Вопрос", candidates);
    const limit = 8192 - 1200 - 64;
    const system = "1".repeat(1 + limit - chatTokens("1", content));
    assert.equal(chatTokens(system, content), limit);
    assert.equal(prepareChat(system, "Вопрос", candidates).content, content);
    assert.throws(() => prepareChat(system + "1", "Вопрос", candidates), {status: 422});
});

test("после слишком большого источника можно взять следующий целиком", () => {
    const candidates = new Map([
        [1, {id: 1, date: "2026-12-01", excerpts: ["\u0001".repeat(800), "\u0002".repeat(800)]}],
        [2, {id: 2, date: "2026-12-02", excerpts: ["Подставка Hoco, 999 рублей"]}],
    ]);
    const {content, selected} = prepareChat("Правила", "Цена?", candidates);
    assert.deepEqual([...selected.keys()], [2]);
    assert.deepEqual(JSON.parse(content).sources, [
        {id: 2, date: "02.12.2026", excerpts: ["Подставка Hoco, 999 рублей"]},
    ]);
    assert.equal(candidates.size, 2);
});

test("отправляем только поместившиеся источники и не принимаем цитату исключённого", async t => {
    const question = "Сколько стоит подставка?";
    const points = Array.from({length: 8}, (_, index) => ({
        payload: {sources: [{
            id: index + 1, date: "2026-12-01", author: "Анна",
            text: "Подставка №" + (index + 1) + ". Цена 999 рублей " + "⚿".repeat(780),
        }]},
    }));
    let sent;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        const body = options.body && JSON.parse(options.body);
        switch (new URL(url).pathname) {
            case "/aliases":
                return Response.json({result: {aliases: [{alias_name: COLLECTION_ALIAS, collection_name: "test"}]}});
            case "/api/embed":
                assert.ok(body.input[0].startsWith("Instruct: "));
                assert.ok(body.input[0].endsWith("Query: " + question));
                return Response.json({embeddings: [[1, 0]]});
            case "/collections/test":
                return Response.json({result: {payload_schema: {"sources[].text": {}}}});
            case "/collections/test/points/query":
            case "/collections/test/points/scroll":
                return Response.json({result: {points}});
            case "/api/chat": {
                const [system, user] = body.messages;
                assert.deepEqual(body.options, {temperature: 0, num_ctx: 8192, num_predict: 1200});
                assert.equal(body.truncate, false);
                assert.equal(body.shift, false);
                assert.ok(chatTokens(system.content, user.content) <= 6928);
                sent = JSON.parse(user.content);
                const facts = [1, 8].map(id => ({
                    text: "Цена 999 рублей", citations: [{id, quote: "Цена 999 рублей"}],
                }));
                return Response.json({message: {content: JSON.stringify({facts, missing: []})}});
            }
            default:
                assert.fail(url);
        }
    });
    const result = await answerQuestion("  " + question + "  ");
    assert.equal(result.questionTokens, countTokens(question));
    assert.equal(sent.question, question);
    assert.deepEqual(sent.sources.map(source => source.id), [1, 2, 3, 4]);
    assert.equal(sent.sources[0].excerpts[0], points[0].payload.sources[0].text);
    assert.deepEqual(result.sources.map(source => source.id), [1]);
});

test("при остановке по лимиту не выдаём даже синтаксически целый JSON за полный ответ", async t => {
    t.mock.method(globalThis, "fetch", async () => Response.json({
        done_reason: "length", message: {content: '{"facts":[],"missing":[]}'},
    }));
    await assert.rejects(chat("Правила", "{}", {}), {status: 502, message: /лимит токенов/});
});
