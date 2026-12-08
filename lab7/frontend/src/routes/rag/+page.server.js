export function load({locals}) {
    return {isAdmin: locals.user.role === "ADMIN"};
}
