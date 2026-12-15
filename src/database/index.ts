import { env } from "#env";
import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const app = getApps()[0] ?? initializeApp({
    credential: applicationDefault(),
    projectId: env.FIREBASE_PROJECT_ID,
});

export const firestore = getFirestore(app);
