// Reads .env into process.env. Imported first by the server and by every
// script. Quiet: dotenv 17 and later prints a line about it otherwise.
import { config } from "dotenv";

config({ quiet: true });
