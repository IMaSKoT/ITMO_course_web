import {COLLECTION_ALIAS, QDRANT_URL} from "./config.js";
import {request} from "./request.js";

const SEARCH_LIMIT = 100;
const SCORE_THRESHOLD = 0.35;
const TEXT_FIELD = "sources[].text";

let textIndex;

function qdrant(route, options) {
    return request(QDRANT_URL + route, "Qdrant", options);
}

export async function activeCollection() {
    const {result} = await qdrant("/aliases");
    return result.aliases.find(item => item.alias_name === COLLECTION_ALIAS)?.collection_name ?? null;
}

function createTextIndex(name) {
    return qdrant(`/collections/${name}/index?wait=true`, {
        method: "PUT", timeout: 30000, allowNotFound: true,
        body: {
            field_name: TEXT_FIELD,
            field_schema: {
                type: "text", tokenizer: "word", lowercase: true, scoring: true,
                stemmer: {type: "snowball", language: "russian"},
                stopwords: {
                    languages: ["russian", "english"],
                    custom: ["когда", "нибудь", "когда-то", "укажи", "какая", "какие", "ответь", "приведи"],
                },
            },
        },
    });
}

async function prepareTextIndex(name) {
    const info = await qdrant("/collections/" + name, {allowNotFound: true});
    if (!info) {
        return false;
    }
    return Boolean(info.result.payload_schema[TEXT_FIELD] || await createTextIndex(name));
}

function ensureTextIndex(name) {
    if (textIndex?.name !== name) {
        const index = {name, ready: prepareTextIndex(name)};
        textIndex = index;
        index.ready.catch(() => {
            if (textIndex === index) {
                textIndex = null;
            }
        });
    }
    return textIndex.ready;
}

export async function createCollection(name, size) {
    await qdrant("/collections/" + name, {method: "PUT", body: {vectors: {size, distance: "Cosine"}}});
    await createTextIndex(name);
}

export function deleteCollection(name) {
    return qdrant("/collections/" + name, {method: "DELETE", allowNotFound: true});
}

export function storePoints(name, points) {
    return qdrant(`/collections/${name}/points?wait=true`, {method: "PUT", body: {points}, timeout: 30000});
}

export function publishCollection(name, previous) {
    const actions = [];
    if (previous) {
        actions.push({delete_alias: {alias_name: COLLECTION_ALIAS}});
    }
    actions.push({create_alias: {alias_name: COLLECTION_ALIAS, collection_name: name}});
    return qdrant("/collections/aliases", {method: "POST", body: {actions}});
}

export async function search(name, vector, question, keywords) {
    if (!await ensureTextIndex(name)) {
        return null;
    }
    const prefetch = [
        {query: vector, limit: SEARCH_LIMIT, score_threshold: SCORE_THRESHOLD},
        {query: {text: question}, using: TEXT_FIELD, limit: SEARCH_LIMIT},
    ];
    if (keywords && keywords !== question.toLowerCase()) {
        prefetch.push({query: {text: keywords}, using: TEXT_FIELD, limit: SEARCH_LIMIT});
    }
    const data = await qdrant(`/collections/${name}/points/query`, {
        method: "POST", allowNotFound: true,
        body: {
            prefetch,
            query: {fusion: "rrf"}, limit: SEARCH_LIMIT, with_payload: true,
        },
    });
    return data?.result.points ?? null;
}

export async function readSourcePoints(name, ids) {
    const points = [];
    let offset;
    do {
        const data = await qdrant(`/collections/${name}/points/scroll`, {
            method: "POST", allowNotFound: true,
            body: {
                filter: {must: [{key: "sources[0].id", match: {any: ids}}]},
                limit: ids.length * 10, offset, with_payload: true,
            },
        });
        if (!data) return null;
        points.push(...data.result.points);
        offset = data.result.next_page_offset;
    } while (offset != null);
    return points;
}
