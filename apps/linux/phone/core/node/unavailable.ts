// Network servers, processes, DNS and workers aren't part of the phone core: importing works, using them throws.
const refuse = (name: string) => () => { throw new Error(`${name} isn't available in the phone core`); };
export const createServer = refuse("net/http createServer"), connect = refuse("net connect"), createConnection = refuse("net connect"), request = refuse("http request"), get = refuse("http get");
export const lookup = refuse("dns lookup"), resolve4 = refuse("dns resolve"), resolve6 = refuse("dns resolve"), resolve = refuse("dns resolve"), resolveTxt = refuse("dns resolve"), reverse = refuse("dns reverse");
export const createSocket = refuse("dgram"), spawn = refuse("child_process spawn"), exec = refuse("child_process exec"), execFile = refuse("child_process execFile"), fork = refuse("child_process fork");
export const isIP = (value: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(value) ? 4 : value.includes(":") ? 6 : 0;
export const isIPv4 = (value: string) => isIP(value) === 4, isIPv6 = (value: string) => isIP(value) === 6;
export class Socket { constructor() { throw new Error("net Socket isn't available in the phone core"); } }
export class Worker { constructor() { throw new Error("worker_threads isn't available in the phone core"); } }
export class TLSSocket extends Socket {}
export class Resolver { setServers() {} getServers() { return []; } resolve4 = resolve4; resolve6 = resolve6; resolve = resolve; resolveTxt = resolveTxt; reverse = reverse; cancel() {} }
export const isMainThread = true, parentPort = null, workerData = null;
export const createRequire = () => refuse("require");
export const Agent = class {};
export const promises = { lookup, resolve4, resolve6, resolve, resolveTxt, reverse };
export const STATUS_CODES = {};
export default { Resolver, createServer, connect, createConnection, request, get, lookup, resolve4, resolve6, resolve, resolveTxt, reverse, createSocket, spawn, exec, execFile, fork, isIP, isIPv4, isIPv6, Socket, Worker, TLSSocket, isMainThread, parentPort, workerData, createRequire, Agent, promises, STATUS_CODES };
