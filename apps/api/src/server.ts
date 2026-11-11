import { openDatabase } from "./db/database";
import { seedDatabase } from "./db/seed";
import { createApp } from "./app";

const db = openDatabase(process.env.NOVA_DB_PATH);
seedDatabase(db);

const port = Number(process.env.API_PORT ?? 3001);
createApp(db).listen(port, () => {
  console.log(`NOVA Control Tower API in ascolto su http://localhost:${port}`);
});
