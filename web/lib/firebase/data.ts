// Apart from app.ts, so the sign-in page does not download the database.
import { getFirestore } from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { app } from "./app";

export const db = getFirestore(app);
export const storage = () => getStorage(app);
