import path from "path-browserify";
export const { join, dirname, basename, extname, resolve, relative, normalize, isAbsolute, sep, delimiter, parse, format } = path;
export const toNamespacedPath = (value: string) => value;
export const posix = path;
export default path;
