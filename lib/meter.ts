export function requestBytes(payload: unknown): number {
	return Buffer.byteLength(JSON.stringify(payload), "utf8");
}

export function httpErrorText(status: number | undefined, retry: number): string | undefined {
	if (status === undefined || status < 400) return;
	const reason = status === 408 ? " · slow upload" : status === 429 ? " · busy" : "";
	return `HTTP ${status} · retry ${retry}${reason}`;
}
