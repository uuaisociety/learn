// Positive list: an upstream addition cannot silently enable an unreviewed route.
// Match only canonical ASCII route segments, before Next routing or body parsing.
export function allowedApi(path: string, method: string) {
	if (!["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH"].includes(method)) return false;
	if (path === "/api/models") return method === "GET";
	return /^\/api\/(?:chat|chats|jobs|events|activity(?:\/abort)?|settings(?:\/(?:appearance|general|graph))?|themes(?:\/[A-Za-z0-9_-]+)?)$/.test(path)
		|| /^\/api\/chats\/[A-Za-z0-9_-]+(?:\/(?:artifact-ui|dismiss|markdown|steer|stream|images\/[a-f0-9]{64}|side-chats(?:\/[A-Za-z0-9_-]+(?:\/stop)?)?))?$/.test(path)
		|| /^\/api\/graph(?:\/(?:costs|coverage\/extract|nodes\/[A-Za-z0-9_-]+|positions|render-settings|sources(?:\/folders\/[A-Za-z0-9_-]+)?|status))?$/.test(path);
}
