import { env } from "#env";
import { applicationDefault, cert, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const serviceAccount = env.FIREBASE_SERVICE_ACCOUNT_JSON
    ? JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON) as { project_id: string; client_email: string; private_key: string }
    : null;
const app = getApps()[0] ?? initializeApp({
    credential: serviceAccount
        ? cert({ projectId: serviceAccount.project_id, clientEmail: serviceAccount.client_email, privateKey: serviceAccount.private_key })
        : applicationDefault(),
    projectId: env.FIREBASE_PROJECT_ID,
});

export const firestore = getFirestore(app);
