import { firestore } from "../build/database/index.js";

try {
  const snapshot = await firestore.doc("system/connection-check").get();
  console.log(`Firestore conectado ao projeto ${process.env.FIREBASE_PROJECT_ID}.`);
  console.log(`Documento de verificação presente: ${snapshot.exists ? "sim" : "não"}.`);
} catch (error) {
  console.error("Não foi possível ler o Firestore:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
