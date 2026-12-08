import { Blob, File, FormData } from "../blob";
import { Headers, Request, Response, fetch } from "../fetch";
Object.assign(globalThis, { Blob, File, FormData, Headers, Request, Response, fetch });
