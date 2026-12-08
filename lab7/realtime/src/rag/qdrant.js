import {COLLECTION_ALIAS, QDRANT_URL} from "./config.js";
import {request} from "./request.js";

const SEARCH_LIMIT = 12;
const SCORE_THRESHOLD = 0.35;

function qdrant(route, options) {
    return request(QDRANT_URL + route, "Qdrant", options);
}

export async function activeCollection() {
    const {result} = await qdrant("/aliases");
    return result.aliases.find(item => item.alias_name === COLLECTION_ALIAS)?.collection_name ?? null;
}

export function createCollection(name, size) {
    return qdrant("/collections/" + name, {method: "PUT", body: {vectors: {size, distance: "Cosine"}}});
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

export async function search(vector) {
    const data = await qdrant(`/collections/${COLLECTION_ALIAS}/points/query`, {
        method: "POST", allowNotFound: true,
        body: {query: vector, limit: SEARCH_LIMIT, score_threshold: SCORE_THRESHOLD, with_payload: true},
    });
    return data?.result.points ?? null;
}
