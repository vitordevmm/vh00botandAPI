type DiscordProfile = {
    displayName: string;
    displayAvatarURL(options: { extension: "png"; size: 128 }): string;
};

function safeDiscordImage(value: unknown) {
    if (typeof value !== "string") return null;
    try {
        const url = new URL(value);
        return url.protocol === "https:" && url.hostname === "cdn.discordapp.com" && /\.(?:png|jpe?g)$/i.test(url.pathname) ? url.toString() : null;
    } catch { return null; }
}

export function licenseProfile(discordId: string, live: DiscordProfile | null, saved: { displayName?: unknown; avatarUrl?: unknown }) {
    const discordName = live?.displayName?.trim() || (typeof saved.displayName === "string" && saved.displayName.trim()) || discordId;
    const discordAvatarUrl = safeDiscordImage(live?.displayAvatarURL({ extension: "png", size: 128 }))
        ?? safeDiscordImage(saved.avatarUrl)
        ?? "https://cdn.discordapp.com/embed/avatars/0.png";
    return { discordName, discordAvatarUrl };
}
