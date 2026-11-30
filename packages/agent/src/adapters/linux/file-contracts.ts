// File tools (OPENOX_FILE_TOOLS): convert between document formats and pack or unpack zip archives on this Host.
const purpose = { type: "string", minLength: 1, maxLength: 80, description: "Short (<10 words) description shown to the user as the step label." };
const path = { type: "string", minLength: 1, maxLength: 1024 };
const written = { type: "object", additionalProperties: false, required: ["path", "files"], properties: { path: { type: "string" }, files: { type: "array", items: { type: "string" } } } };

export const fileContracts = {
  "ox.fs.convert": {
    description: "Convert a file to another format on this Host and save it: `await ox.fs.convert({ purpose, from, to, overwrite? })`. The format comes from `to`'s extension. "
      + "Supported: Word/OpenDocument/RTF ↔ .docx .odt .rtf .pdf .html .txt; Excel/OpenDocument sheets → .xlsx .ods .pdf, or .csv (one file per sheet, named <name>-<sheet>.csv when there are several); "
      + "PowerPoint/OpenDocument slides → .pptx .odp .pdf .png; .csv/.tsv or a .json array of objects → .xlsx .ods .csv .pdf; "
      + ".md/.txt/.html → .docx .odt .rtf .pdf .png .html; .svg/.html → .png .pdf (rendered offline, no network); a .md outline → .pptx (each `# Heading` is a slide, its bullets and lines are the slide text); "
      + ".pdf → .png (one image per page, at most 20) or .txt. "
      + "To make an Excel, Word, PowerPoint, PDF or image file, write the content as CSV, Markdown, HTML or SVG (charts: SVG or HTML with inline SVG) in this chat's folder or /tmp, then convert it once to the requested path. "
      + "Paths resolve like ox.fs.write; an existing `to` is kept unless overwrite is true. Returns the saved path and every file written.",
    inputSchema: { type: "object", additionalProperties: false, required: ["purpose", "from", "to"], properties: { purpose, from: { ...path, description: "Source file." },
      to: { ...path, description: "Destination file; its extension picks the format." }, overwrite: { type: "boolean", description: "Replace an existing destination (default false)." } } },
    outputSchema: written,
  },
  "ox.fs.zip": {
    description: "Pack files and folders into a .zip on this Host: `await ox.fs.zip({ purpose, paths, to, overwrite? })`. Folders are added with their contents; entries keep paths relative to each listed item's parent. At most 2,000 files and 200 MB.",
    inputSchema: { type: "object", additionalProperties: false, required: ["purpose", "paths", "to"], properties: { purpose,
      paths: { type: "array", minItems: 1, maxItems: 200, items: path }, to: { ...path, description: "Destination ending in .zip." }, overwrite: { type: "boolean" } } },
    outputSchema: { type: "object", additionalProperties: false, required: ["path", "entries", "bytes"], properties: { path: { type: "string" }, entries: { type: "integer" }, bytes: { type: "integer" } } },
  },
  "ox.fs.unzip": {
    description: "Extract a .zip into a folder on this Host so its files can be read: `await ox.fs.unzip({ purpose, from, to })`. `to` must be a new or empty folder. Skips unsafe paths; at most 2,000 files and 200 MB.",
    inputSchema: { type: "object", additionalProperties: false, required: ["purpose", "from", "to"], properties: { purpose, from: path, to: { ...path, description: "Folder to extract into." } } },
    outputSchema: written,
  },
};
