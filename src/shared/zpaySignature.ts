import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyZpaySignature(raw: Buffer, timestamp: string, signature: string, secret: string, now = Date.now()) {
    if (!/^\d{10}$/.test(timestamp) || !/^[a-f0-9]{64}$/.test(signature) || !secret) return false;
    if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
    const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(raw).digest();
    return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}
