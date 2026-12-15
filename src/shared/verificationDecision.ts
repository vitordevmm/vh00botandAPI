export type VerificationStatus = "banned" | "review" | "verified";

export function decideVerificationStatus(input: {
    previousStatus?: string;
    directBan: boolean;
    blockedIp: boolean;
    knownOtherAccounts: boolean;
    approvedSharedIp: boolean;
}): VerificationStatus {
    if (input.previousStatus === "banned" || input.directBan) return "banned";
    if (!input.approvedSharedIp && (input.blockedIp || (input.knownOtherAccounts && input.previousStatus !== "verified"))) return "review";
    if (input.previousStatus === "review") return "review";
    return "verified";
}
