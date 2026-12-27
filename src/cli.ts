#!/usr/bin/env node
// @ts-nocheck
/**
 * outline-tool — CLI wrapper for the @cereb/outline-wiki-openclaw-plugin.
 *
 * Allows all 15 plugin methods to be invoked from any shell / terminal,
 * independently of OpenClaw / OpenCode / Wecom DM.
 *
 * Reuses the same raw outlineFetch/auth config as the OpenClaw entry point.
 * Reads env (OUTLINE_API_TOKEN / OUTLINE_ENDPOINT / OUTLINE_DEFAULT_COLLECTION_ID)
 * the same way as the plugin.
 *
 * Method names are 100% aligned with the OpenClaw native tools (named tools):
 * both the native tool names (outline_doc_list / outline_search_query / ...) and the short
 * category.method names (doc.list / search.query / ...) are accepted.
 *
 * Usage:
 *   outline-tool <method> '<args-json>'
 *
 * Examples (native tool names):
 *   outline-tool outline_doc_list '{"limit":2}'
 *   outline-tool outline_doc_get '{"id":"..."}'
 *   outline-tool outline_search_query '{"query":"redis sentinel"}'
 *   outline-tool outline_collection_list '{}'
 *   outline-tool outline_collection_create '{"name":"Incidents"}'
 *   outline-tool outline_collection_update '{"id":"...","permission":"read_write"}'
 *   outline-tool outline_rev_log '{"documentId":"...","limit":5}'
 *   outline-tool outline_attachment_upload '{"name":"x.png","url":"https://...","preset":"documentAttachment","documentId":"..."}'
 *   outline-tool outline_attachment_upload '{"name":"x.png","path":"/tmp/x.png"}'
 *
 * Examples (short category.method names, backward compat):
 *   outline-tool doc.list '{"limit":2}'
 *   outline-tool doc.get '{"id":"..."}'
 *   outline-tool search.query '{"query":"redis sentinel"}'
 *   outline-tool attachment.upload '{"name":"x.png","url":"https://...","preset":"documentAttachment"}'
 *
 * Output: JSON to stdout on success; non-zero exit on failure.
 *
 * Exit codes: 0=ok, 2=JSON parse, 3=dispatch error, 4=shape error, 5=biz error
 */

import * as fs from "node:fs";
import * as os from "node:os";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  runPatchPreflight,
  runPatchVerification,
} from "./patch-guard.js";
import {
  normalizeId,
  normalizeLimit,
  normalizeOffset,
  normalizeOptionalId,
  OUTLINE_MAX_LIMIT,
  REV_LOG_MAX_LIMIT,
} from "./param-normalize.js";

// 100% parity with the OpenClaw native tool (named tool) names (outline_*).
const MCP_ALIASES: Record<string, string> = {
  outline_doc_list: "doc.list",
  outline_doc_get: "doc.get",
  outline_doc_create: "doc.create",
  outline_doc_update: "doc.update",
  outline_doc_delete: "doc.delete",
  outline_doc_archive: "doc.archive",
  outline_doc_restore: "doc.restore",
  outline_doc_move: "doc.move",
  outline_search_query: "search.query",
  outline_collection_list: "collection.list",
  outline_collection_documents: "collection.documents",
  outline_collection_create: "collection.create",
  outline_collection_update: "collection.update",
  outline_rev_log: "doc.rev_log",
  outline_attachment_upload: "attachment.upload",
};

const ATTACHMENT_PRESETS = ["documentAttachment", "avatar", "emoji"];

function readOpenClawOutlineConfig() {
  try {
    const p = os.homedir() + "/.openclaw/openclaw.json";
    const raw = fs.readFileSync(p, "utf-8");
    const cfg = JSON.parse(raw);
    const o = cfg?.plugins?.entries?.["outline-wiki-openclaw-plugin"]?.config ?? {};
    return {
      apiToken: typeof o.apiToken === "string" ? o.apiToken : void 0,
      endpoint: typeof o.endpoint === "string" ? o.endpoint : void 0,
      mcpEndpoint: typeof o.mcpEndpoint === "string" ? o.mcpEndpoint : void 0,
      defaultCollectionId: typeof o.defaultCollectionId === "string" ? o.defaultCollectionId : void 0,
    };
  } catch {
    return {};
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    printUsage();
    process.exit(1);
  }
  const raw = argv[0]; // e.g. "doc.list", "doc list", or native tool name "outline_doc_list"
  const argsStr = argv.slice(1).join(" ");

  if (raw === "--help" || raw === "-h" || argsStr === "--help" || argsStr === "-h") {
    printUsage();
    process.exit(0);
  }

  // Resolve native tool name (outline_doc_list) → category.method, else use as-is.
  const target = MCP_ALIASES[raw] ?? raw;

  // parse "<category>.<method>" or "<category> <method>"
  const parts = target.split(/[. ]/);
  if (parts.length < 2) {
    console.error(`outline-tool: invalid target "${raw}". Use <category>.<method> or the native tool name (outline_doc_list etc).`);
    process.exit(2);
  }
  const category = parts[0];
  const method = parts.slice(1).join(".");
  const supported = validCategories();
  if (!supported.includes(category)) {
    console.error(`outline-tool: unknown category "${category}". Supported: ${supported.join(" | ")}`);
    process.exit(2);
  }

  let args = {};
  if (argsStr.length > 0) {
    try {
      const parsed = JSON.parse(argsStr);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        console.error("outline-tool: args must be a JSON object");
        process.exit(2);
      }
      args = parsed;
    } catch (e) {
      console.error(`outline-tool: failed to parse args JSON: ${(e).message}`);
      process.exit(2);
    }
  }

  // Read config: env first, then fallback to openclaw.json plugins config
  let apiToken = process.env.OUTLINE_API_TOKEN || process.env.OUTLINE_TOKEN || "";
  let endpoint = process.env.OUTLINE_ENDPOINT || "";
  let mcpEndpoint = process.env.OUTLINE_MCP_ENDPOINT || "";
  let defaultCollectionId = process.env.OUTLINE_DEFAULT_COLLECTION_ID || "";
  if (!apiToken || !endpoint) {
    const oc = readOpenClawOutlineConfig();
    if (oc.apiToken) apiToken = oc.apiToken;
    if (oc.endpoint) endpoint = oc.endpoint;
    if (oc.mcpEndpoint) mcpEndpoint = oc.mcpEndpoint;
    if (oc.defaultCollectionId) defaultCollectionId = oc.defaultCollectionId;
  }
  if (!apiToken || !endpoint) {
    console.error("outline-tool: missing required credentials. Set OUTLINE_API_TOKEN + OUTLINE_ENDPOINT env, or config them in openclaw.json plugins.entries.outline-wiki-openclaw-plugin.config");
    process.exit(3);
  }

  const cfg = { apiToken, endpoint, mcpEndpoint, defaultCollectionId };

  let result;
  try {
    result = await dispatch(category, method, args, cfg);
  } catch (e) {
    console.error(`outline-tool: dispatch failed: ${(e).message}`);
    process.exit(3);
  }

  const text = result?.content?.[0]?.text;
  if (typeof text !== "string") {
    console.error("outline-tool: unexpected result shape");
    process.exit(4);
  }
  console.log(text);
  if (result.isError === true) {
    process.exit(5);
  }
}

async function dispatch(
  category: string,
  method: string,
  args: Record<string, unknown>,
  cfg: { apiToken: string; endpoint: string; mcpEndpoint?: string; defaultCollectionId?: string },
) {
  switch (category) {
    case "doc":
      return dispatchDoc(method, args, cfg);
    case "collection":
      return dispatchCollection(method, args, cfg);
    case "search":
      return dispatchSearch(method, args, cfg);
    case "attachment":
      return dispatchAttachment(method, args, cfg);
    default:
      return textResult({ error: `Unknown category: ${category}` });
  }
}

// --- doc handlers (mirror the plugin) ---

async function dispatchDoc(
  method: string,
  args: Record<string, unknown>,
  cfg: { apiToken: string; endpoint: string; defaultCollectionId?: string },
) {
  switch (method) {
    case "list": {
      // Mirror index.ts docList: CP-3752 pagination normalization
      // (number | numeric string; values above the Outline API maximum
      // are clamped, never rejected).
      // CP-2559: includeArchived defaults to false — Outline's
      // `documents.list` already defaults to excluding archived docs
      // server-side, but we re-enforce client-side for parity with the
      // native tool + consistency across outline versions.
      const includeArchived =
        typeof args.includeArchived === "boolean" ? args.includeArchived : false;
      const limit = normalizeLimit(args.limit, {
        label: "limit",
        fallback: 25,
        max: OUTLINE_MAX_LIMIT,
      });
      if (!limit.ok) return textResult({ error: limit.error });
      const offset = normalizeOffset(args.offset, {
        label: "offset",
        fallback: 0,
      });
      if (!offset.ok) return textResult({ error: offset.error });
      const body: Record<string, unknown> = {
        limit: limit.value,
        offset: offset.value,
      };
      // CP-3752: `collectionId` is an ID-like parameter — string or integer,
      // trimmed. Invalid types are rejected instead of being stringified.
      const collectionId = normalizeOptionalId(args.collectionId, "collectionId");
      if (!collectionId.ok) return textResult({ error: collectionId.error });
      if (collectionId.value !== undefined) body.collectionId = collectionId.value;
      if (typeof args.query === "string") body.query = args.query;
      if (includeArchived) {
        body.statusFilter = ["archived", "published", "draft"];
      }
      let data;
      try {
        data = await outlineFetch(cfg, "documents.list", body);
      } catch (err) {
        return textResult({ error: `documents.list failed: ${(err).message}` });
      }
      // CP-2379: strip `text` (full markdown body) from every doc — see
      // trimDocBody in src/index.ts. CLI parity with the native tool.
      // CP-2559: defensive client-side archive filter + archivedAt metadata.
      let trimmedDocs = Array.isArray(data?.data)
        ? data.data.map(trimDocBody)
        : [];
      if (!includeArchived) {
        trimmedDocs = trimmedDocs.filter(
          (d) => d == null || d.archivedAt == null,
        );
      }
      return textResult({
        ok: true,
        method: "documents.list",
        request: body,
        documents: trimmedDocs,
        pagination: data?.pagination ?? null,
      });
    }
    case "get": {
      // CP-3752: `id` accepts a string or an integer and is trimmed.
      const id = normalizeId(args.id, "id");
      if (!id.ok) return textResult({ error: `doc.get requires a non-empty \`id\` (string or integer). ${id.error}` });
      const data = await outlineFetch(cfg, "documents.info", { id: id.value });
      return textResult({ ok: true, method: "documents.info", ...data?.data ?? {} });
    }
    case "create": {
      if (typeof args.title !== "string" || args.title.length === 0) {
        return textResult({ error: "doc.create requires a non-empty `title` (string)" });
      }
      if (typeof args.text !== "string") {
        return textResult({ error: "doc.create requires `text` (string) argument (markdown body)." });
      }
      // collectionId resolution order: explicit args.collectionId > cfg.defaultCollectionId.
      // Mirrors index.ts docCreate — both args AND config can supply it, both missing = hard error
      // (no silent drop, no implicit first-collection fallback).
      //
      // CP-3752: `collectionId` accepts a string or an integer and is trimmed.
      const argCollectionId = normalizeOptionalId(args.collectionId, "collectionId");
      if (!argCollectionId.ok) {
        return textResult({ error: `doc.create requires \`collectionId\` (string or integer). ${argCollectionId.error}` });
      }
      const collectionId = argCollectionId.value ?? cfg.defaultCollectionId;
      if (!collectionId) {
        return textResult({
          error:
            "doc.create requires `collectionId` (string) — pass it as an arg, or set `defaultCollectionId` in the plugin config.",
        });
      }
      // CP-3752: `parentDocumentId` accepts a string or an integer and is trimmed.
      const parentDocumentId = normalizeOptionalId(
        args.parentDocumentId,
        "parentDocumentId",
      );
      if (!parentDocumentId.ok) {
        return textResult({ error: parentDocumentId.error });
      }
      const body: Record<string, unknown> = { title: args.title, text: args.text, collectionId, publish: args.publish ?? true };
      if (parentDocumentId.value !== undefined) {
        body.parentDocumentId = parentDocumentId.value;
      }
      let data;
      try {
        data = await outlineFetch(cfg, "documents.create", body);
      } catch (err) {
        return textResult({ error: `documents.create failed: ${(err).message}` });
      }
      const created = data?.data ?? null;
      const createdId = created?.id;
      if (typeof createdId !== "string" || createdId.length === 0) {
        return textResult({
          error: "documents.create returned empty data — server may have failed silently",
        });
      }
      // Mirror index.ts verifyCreatedDocument: confirm data.id via documents.info.
      try {
        await verifyCreatedDocument(cfg, createdId);
      } catch (err) {
        return textResult({
          error: `documents.create verify failed for id "${createdId}": ${(err).message}`,
        });
      }
      // CP-2379: round-trip trim — don't echo the full markdown body. The
      // agent just sent `text`; it doesn't need to receive it back. Keep
      // the trimmed document for navigation (matches the native tool path's
      // `document` shape post-trim; `summary` is the convenience subset).
      return textResult({
        ok: true,
        method: "documents.create",
        // CP-2395: trim request echo too — mirror src/index.ts
        // `trimCreateRequest`. Keeps native tool ↔ CLI byte-for-byte identical on
        // `request` shape (CP-2060 parity contract).
        request: trimCreateRequest(body),
        document: created ? trimDocBody(created) : null,
        summary: created
          ? {
              id: created.id,
              title: created.title,
              url: created.url,
              urlId: created.urlId,
              revision: created.revision,
              publishedAt: created.publishedAt ?? null,
            }
          : null,
      });
    }
    case "update": {
      // CP-3752: `id` accepts a string or an integer and is trimmed.
      const id = normalizeId(args.id, "id");
      if (!id.ok) return textResult({ error: `doc.update requires a non-empty \`id\` (string or integer). ${id.error}` });
      // Mirrors index.ts docUpdate fail-fast: outline's documents.update schema does NOT
      // include parentDocumentId — server silently drops it. Callers must use doc.move.
      if (args.parentDocumentId !== undefined) {
        return textResult({
          error:
            "doc.update does not accept `parentDocumentId` — the outline server silently drops it. " +
            "To reparent, use doc.move with the new `collectionId` (same collection is fine) and the new `parentDocumentId`.",
        });
      }
      if (typeof args.text !== "string" && typeof args.title !== "string") {
        return textResult({
          error: "doc.update requires at least one of `text` or `title` (string) to change.",
        });
      }
      const body = { id: id.value };
      if (typeof args.text === "string") {
        body.text = args.text;
        body.editMode = typeof args.editMode === "string" ? args.editMode : "replace";
      }
      if (typeof args.title === "string") body.title = args.title;
      if (typeof args.publish === "boolean") body.publish = args.publish;
      // findText passthrough — mirrors src/index.ts docUpdate. Meaningful only
      // when editMode=patch; the server returns 400 (missing) / 404 (no
      // match) — never a silent full-doc replace. We forward it whenever the
      // caller supplied a non-empty string so the wire body matches what the
      // caller asked for; the server-side schema check decides whether to
      // apply it.
      if (typeof args.findText === "string") {
        body.findText = args.findText;
      }

      // ===== CP-3689: patch guardrail — mirrors src/index.ts docUpdate =====
      //
      // PRE-submit: `findText` must match EXACTLY ONCE in the current body
      // (the server replaces only the first occurrence, and a stale anchor
      // can only be diagnosed after the write already landed). 0 or >1
      // matches → hard error, NO documents.update call is sent.
      //
      // POST-submit: read the body back and compare the changed region with
      // the submitted text — the server rewrites some markdown constructs
      // (a code span nested inside bold comes back with the emphasis
      // markers moved), which would otherwise go unnoticed behind an
      // HTTP 200 / ok:true.
      const isPatch = body.editMode === "patch";
      let patchBeforeBody = null;
      if (isPatch) {
        const findText = typeof args.findText === "string" ? args.findText : "";
        if (findText.length === 0) {
          // The server would answer `400 validation_error: findText is
          // required when using patch editMode` anyway; failing here with
          // the same wording keeps the error contract stable (and saves a
          // round-trip).
          return textResult({
            error:
              "outline_doc_update patch preflight failed: 400 validation_error: findText is required when using patch editMode — no update was sent.",
          });
        }
        const preflight = await runPatchPreflight(id.value, findText, (docId) =>
          fetchDocText(cfg, docId),
        );
        if (!preflight.ok) {
          return textResult({ error: preflight.error });
        }
        patchBeforeBody = preflight.body;
      }

      const warnings = [];
      let data;
      try {
        data = await outlineFetch(cfg, "documents.update", body);
      } catch (err) {
        return textResult({ error: `documents.update failed: ${(err).message}` });
      }
      const updated = data?.data ?? null;

      // ===== CP-3689: post-submit read-back verification — mirrors src/index.ts =====
      let patchVerification;
      if (isPatch && patchBeforeBody !== null && typeof body.text === "string") {
        patchVerification = await runPatchVerification(
          id.value,
          patchBeforeBody,
          body.text,
          (docId) => fetchDocText(cfg, docId),
        );
        if (!patchVerification.verified) {
          warnings.push(
            patchVerification.reason ??
              "patch verification failed: the stored text does not match the submitted replacement text.",
          );
        }
      }

      // Best-effort changelog write (mirrors index.ts writeChangelog).
      if (typeof args.changelog === "string" && args.changelog.length > 0) {
        const cl = await writeChangelog(id.value, args.changelog, cfg);
        if ("warning" in cl) {
          if (args.strictChangelog === true) {
            return textResult({
              error: `documents.update changelog write failed with strictChangelog=true: ${cl.warning}`,
              method: "documents.update",
              // CP-2395: trim request echo too — same parity rationale as
              // the ok path. Mirror src/index.ts `trimUpdateRequest`.
              request: trimUpdateRequest(body),
              // CP-2379: trim body on the strict-error path too.
              document: updated ? trimDocBody(updated) : null,
            });
          }
          warnings.push(cl.warning);
        }
      }

      return textResult({
        ok: true,
        method: "documents.update",
        // CP-2395: trim request echo too — mirror src/index.ts
        // `trimUpdateRequest`. Keeps native tool ↔ CLI byte-for-byte identical.
        request: trimUpdateRequest(body),
        // CP-2379: round-trip trim — see doc.create for the rationale.
        // Matches the native tool path's `document` shape post-trim.
        document: updated ? trimDocBody(updated) : null,
        summary: updated
          ? {
              id: updated.id,
              title: updated.title,
              url: updated.url,
              urlId: updated.urlId,
              revision: updated.revision,
              updatedAt: updated.updatedAt ?? null,
            }
          : null,
        warnings: warnings.length > 0 ? warnings : undefined,
        // CP-3689: patch read-back result (only for editMode=patch).
        patchVerification: patchVerification ?? undefined,
      });
    }
    case "delete": {
      // CP-3752: `id` accepts a string or an integer and is trimmed.
      const id = normalizeId(args.id, "id");
      if (!id.ok) return textResult({ error: `doc.delete requires a non-empty \`id\` (string or integer). ${id.error}` });
      const data = await outlineFetch(cfg, "documents.delete", { id: id.value, permanent: args.permanent === true });
      return textResult({ ok: true, method: "documents.delete", ...data?.data ?? {} });
    }
    case "archive": {
      // CP-3752: `id` accepts a string or an integer and is trimmed.
      const id = normalizeId(args.id, "id");
      if (!id.ok) return textResult({ error: `doc.archive requires a non-empty \`id\` (string or integer). ${id.error}` });
      const data = await outlineFetch(cfg, "documents.archive", { id: id.value });
      return textResult({ ok: true, method: "documents.archive", ...data?.data ?? {} });
    }
    case "restore": {
      // CP-3752: `id` accepts a string or an integer and is trimmed.
      const id = normalizeId(args.id, "id");
      if (!id.ok) return textResult({ error: `doc.restore requires a non-empty \`id\` (string or integer). ${id.error}` });
      const data = await outlineFetch(cfg, "documents.restore", { id: id.value });
      return textResult({ ok: true, method: "documents.restore", ...data?.data ?? {} });
    }
    case "move": {
      // CP-3752: `id` / `collectionId` / `parentDocumentId` accept a string
      // or an integer and are trimmed.
      const id = normalizeId(args.id, "id");
      if (!id.ok) return textResult({ error: `doc.move requires a non-empty \`id\` (string or integer). ${id.error}` });
      const collectionId = normalizeId(args.collectionId, "collectionId");
      if (!collectionId.ok) return textResult({ error: `doc.move requires \`collectionId\` (string or integer). ${collectionId.error}` });
      const parentDocumentId = normalizeOptionalId(args.parentDocumentId, "parentDocumentId");
      if (!parentDocumentId.ok) return textResult({ error: parentDocumentId.error });
      const body: Record<string, unknown> = { id: id.value, collectionId: collectionId.value };
      if (parentDocumentId.value !== undefined) body.parentDocumentId = parentDocumentId.value;
      const data = await outlineFetch(cfg, "documents.move", body);
      return textResult({ ok: true, method: "documents.move", ...data?.data ?? {} });
    }
    case "rev_log": {
      // CP-3752: `documentId` accepts a string or an integer and is trimmed;
      // `limit` accepts a number or a numeric string and is clamped to 20.
      const documentId = normalizeId(args.documentId, "documentId");
      if (!documentId.ok) return textResult({ error: `doc.rev_log requires a non-empty \`documentId\` (string or integer) argument. ${documentId.error}` });
      const normalizedLimit = normalizeLimit(args.limit, {
        label: "limit",
        fallback: 5,
        max: REV_LOG_MAX_LIMIT,
      });
      if (!normalizedLimit.ok) return textResult({ error: normalizedLimit.error });
      const limit = normalizedLimit.value;
      const data = await outlineFetch(cfg, "revisions.list", { documentId: documentId.value, limit });
      return textResult({ ok: true, method: "revisions.list", revisions: data?.data ?? [], pagination: data?.pagination ?? null });
    }
    default:
      return textResult({ error: `Unknown doc method: ${method}` });
  }
}

async function dispatchCollection(
  method: string,
  args: Record<string, unknown>,
  cfg: { apiToken: string; endpoint: string },
) {
  if (method === "list") {
    // CP-3752: pagination accepts a number or a numeric string; values
    // above the Outline API maximum are clamped (never rejected).
    const limit = normalizeLimit(args.limit, {
      label: "limit",
      fallback: 25,
      max: OUTLINE_MAX_LIMIT,
    });
    if (!limit.ok) return textResult({ error: limit.error });
    const offset = normalizeOffset(args.offset, {
      label: "offset",
      fallback: 0,
    });
    if (!offset.ok) return textResult({ error: offset.error });
    const body = { limit: limit.value, offset: offset.value };
    const data = await outlineFetch(cfg, "collections.list", body);
    return textResult({ ok: true, method: "collections.list", collections: data?.data ?? [], pagination: data?.pagination ?? null });
  }
  if (method === "documents") {
    // CP-2559: includeArchived defaults to false. The endpoint returns a
    // NavigationNode tree (server-side `Document.toNavigationNode` defaults
    // to `includeArchived: false`), and the response shape does NOT carry
    // `archivedAt` for us to filter on — so the server-side default already
    // handles exclusion. We accept the flag for API symmetry with
    // `outline_search_query` / `outline_doc_list`, but it currently has no
    // effect (documented in the native tool description).
    const includeArchived =
      typeof args.includeArchived === "boolean" ? args.includeArchived : false;
    // CP-3752: `id` accepts a string or an integer and is trimmed;
    // pagination accepts a number or a numeric string.
    const id = normalizeId(args.id, "id");
    if (!id.ok) return textResult({ error: `collection.documents requires a non-empty \`id\` (string or integer). ${id.error}` });
    const limit = normalizeLimit(args.limit, {
      label: "limit",
      fallback: 25,
      max: OUTLINE_MAX_LIMIT,
    });
    if (!limit.ok) return textResult({ error: limit.error });
    const offset = normalizeOffset(args.offset, {
      label: "offset",
      fallback: 0,
    });
    if (!offset.ok) return textResult({ error: offset.error });
    const body = { id: id.value, limit: limit.value, offset: offset.value };
    const data = await outlineFetch(cfg, "collections.documents", body);
    return textResult({
      ok: true,
      method: "collections.documents",
      request: { ...body, includeArchived },
      documents: data?.data ?? [],
      pagination: data?.pagination ?? null,
    });
  }
  if (method === "create") {
    if (typeof args.name !== "string" || args.name.length === 0) {
      return textResult({ error: "collection.create requires a non-empty `name` (string)" });
    }
    const body: Record<string, unknown> = { name: args.name };
    if (typeof args.description === "string" && args.description.length > 0) body.description = args.description;
    if (typeof args.icon === "string" && args.icon.length > 0) body.icon = args.icon;
    if (typeof args.color === "string" && args.color.length > 0) body.color = args.color;
    // permission default = "read_write" (not null — that would make the
    // collection admin-only and is the root cause of "I created a collection
    // but nobody can see it" incidents).
    if (typeof args.permission === "string" && args.permission.length > 0) {
      body.permission = args.permission;
    } else {
      body.permission = "read_write";
    }
    if (typeof args.sharing === "boolean") {
      body.sharing = args.sharing;
    } else {
      body.sharing = true;
    }
    const data = await outlineFetch(cfg, "collections.create", body);
    return textResult({ ok: true, method: "collections.create", collection: data?.data ?? null });
  }
  if (method === "update") {
    // CP-3752: `id` accepts a string or an integer and is trimmed.
    const id = normalizeId(args.id, "id");
    if (!id.ok) return textResult({ error: `collection.update requires a non-empty \`id\` (string or integer). ${id.error}` });
    const mutable = ["name", "description", "icon", "color", "permission", "sharing"];
    const hasAny = mutable.some((k) => typeof args[k] !== "undefined");
    if (!hasAny) {
      return textResult({ error: "collection.update requires at least one of " + mutable.join(", ") });
    }
    const body: Record<string, unknown> = { id: id.value };
    for (const k of mutable) {
      if (typeof args[k] !== "undefined") body[k] = args[k];
    }
    const data = await outlineFetch(cfg, "collections.update", body);
    return textResult({ ok: true, method: "collections.update", collection: data?.data ?? null });
  }
  return textResult({ error: `Unknown collection method: ${method}` });
}

async function dispatchSearch(
  method: string,
  args: Record<string, unknown>,
  cfg: { apiToken: string; endpoint: string },
) {
  if (typeof args.query !== "string" || args.query.trim().length === 0) {
    return textResult({ error: "search.query requires a non-empty `query` (string)" });
  }
  // CP-2559: includeArchived defaults to false — Outline's `documents.search`
  // does NOT exclude archived docs by default, so we must filter client-side.
  const includeArchived =
    typeof args.includeArchived === "boolean" ? args.includeArchived : false;
  // Mirror index.ts searchQuery: CP-3752 pagination normalization
  // (number | numeric string; values above the Outline API maximum are
  // clamped, never rejected). Limit default = 25 (not 10).
  const limit = normalizeLimit(args.limit, {
    label: "limit",
    fallback: 25,
    max: OUTLINE_MAX_LIMIT,
  });
  if (!limit.ok) return textResult({ error: limit.error });
  const offset = normalizeOffset(args.offset, {
    label: "offset",
    fallback: 0,
  });
  if (!offset.ok) return textResult({ error: offset.error });
  const body: Record<string, unknown> = {
    query: args.query,
    limit: limit.value,
    offset: offset.value,
  };
  // CP-3752: `collectionId` is an ID-like parameter — string or integer,
  // trimmed. Invalid types are rejected instead of being stringified.
  const collectionId = normalizeOptionalId(args.collectionId, "collectionId");
  if (!collectionId.ok) return textResult({ error: collectionId.error });
  if (collectionId.value !== undefined) body.collectionId = collectionId.value;
  if (includeArchived) {
    body.statusFilter = ["archived", "published", "draft"];
  }
  let data;
  try {
    data = await outlineFetch(cfg, "documents.search", body);
  } catch (err) {
    return textResult({ error: `documents.search failed: ${(err).message}` });
  }
  // CP-2379: strip `document.text` from each hit — see trimSearchHit in
  // src/index.ts. CLI parity with the native tool.
  // CP-2559: defensive client-side archive filter + archivedAt metadata
  // (trimSearchHit / trimDocBody pass through `archivedAt`).
  let hits = Array.isArray(data?.data)
    ? data.data.map(trimSearchHit)
    : [];
  if (!includeArchived) {
    hits = hits.filter((h) => {
      const d = h?.document;
      return d == null || d.archivedAt == null;
    });
  }
  return textResult({
    ok: true,
    method: "documents.search",
    request: body,
    documents: hits,
    pagination: data?.pagination ?? null,
  });
}

async function dispatchAttachment(
  method: string,
  args: Record<string, unknown>,
  cfg: { apiToken: string; endpoint: string },
) {
  if (method !== "upload") return textResult({ error: `Unknown attachment method: ${method}` });
  if (typeof args.name !== "string" || args.name.length === 0) {
    return textResult({ error: "attachment.upload requires a non-empty `name` (string) argument." });
  }
  if (typeof args.url !== "string" && typeof args.path !== "string") {
    return textResult({
      error:
        "attachment.upload requires either `url` (string, outline fetches it) or `path` (string, plugin reads + uploads).",
    });
  }
  const presetRaw = typeof args.preset === "string" ? args.preset : "documentAttachment";
  if (!ATTACHMENT_PRESETS.includes(presetRaw)) {
    return textResult({ error: `attachment.upload preset must be one of: ${ATTACHMENT_PRESETS.join(", ")}.` });
  }
  const preset = presetRaw;

  // Branch A: caller provides a URL. outline's `attachments.createFromUrl`
  // endpoint fetches the URL server-side, attaches the resulting file to
  // the given document, and returns the attachment record in one round-trip.
  if (typeof args.url === "string") {
    if (preset !== "documentAttachment") {
      return textResult({
        error:
          "attachment.upload with `url` only supports preset=documentAttachment; use `path` for avatar/emoji.",
      });
    }
    // CP-3752: `documentId` accepts a string or an integer and is trimmed.
    const documentId = normalizeId(args.documentId, "documentId");
    if (!documentId.ok) {
      return textResult({
        error:
          "attachment.upload with `url` requires `documentId` (string, UUID) — outline's createFromUrl endpoint refuses document attachments without a target document. " +
          documentId.error,
      });
    }
    const body = { name: args.name, url: args.url, documentId: documentId.value, preset };
    let attachment: any;
    try {
      const data = await outlineFetch(cfg, "attachments.createFromUrl", body);
      attachment = data?.data ?? null;
    } catch (err) {
      return textResult({
        error: `attachments.createFromUrl failed: ${(err).message}`,
      });
    }

    // CP-2499/2505 (Fix B): outline's createFromUrl endpoint happily returns a
    // row with `size: "0"` when the source URL is unreachable (404 / DNS fail /
    // network error). The CLI must NOT silently report ok:true in that case —
    // mirror src/index.ts attachmentUpload semantics so native tool and CLI stay in
    // sync. Treat empty / "0" / 0 / missing `size` as an empty-attachment error.
    const rawSize = attachment?.size;
    const sizeIsEmpty =
      rawSize === undefined ||
      rawSize === null ||
      rawSize === "" ||
      rawSize === "0" ||
      rawSize === 0;
    if (!attachment || !attachment.id || sizeIsEmpty) {
      return textResult({
        error: "源 URL 不可达或抓取失败,附件为空",
        method: "attachments.createFromUrl",
        request: { name: args.name, url: args.url, documentId: documentId.value, preset },
        attachment,
      });
    }

    return textResult({
      ok: true,
      method: "attachments.createFromUrl",
      request: { name: args.name, url: args.url, documentId: documentId.value, preset },
      attachment,
      summary: attachment ? { id: attachment.id, name: args.name, url: attachment.url ?? null } : null,
    });
  }

  // Branch B: caller provides a local file path. Read the file, mint an S3
  // presigned POST via `attachments.create` (step 1), then PUT to S3 (step 2).
  const path = args.path as string;
  const contentType =
    typeof args.contentType === "string" && args.contentType.length > 0
      ? args.contentType
      : "application/octet-stream";
  // CP-3752: `documentId` accepts a string or an integer and is trimmed.
  const optionalDocumentId = normalizeOptionalId(args.documentId, "documentId");
  if (!optionalDocumentId.ok) {
    return textResult({ error: optionalDocumentId.error });
  }
  const documentId = optionalDocumentId.value;

  let buffer: Buffer;
  try {
    buffer = await readFile(path);
  } catch (err) {
    return textResult({ error: `attachment.upload failed to read local file: ${(err).message}` });
  }
  const size = buffer.length;

  let step1: any;
  try {
    step1 = await outlineFetch(cfg, "attachments.create", {
      name: args.name,
      contentType,
      size,
      documentId,
      preset,
    });
  } catch (err) {
    return textResult({ error: `attachments.create (step 1) failed: ${(err).message}` });
  }

  const { uploadUrl, form, attachment } = step1?.data ?? {};
  if (typeof uploadUrl !== "string" || !form || typeof form !== "object") {
    return textResult({
      error:
        "attachments.create did not return uploadUrl/form — outline API contract changed?",
      hint: "See outline server source: server/routes/api/attachments/attachments.ts `attachments.create` handler.",
    });
  }

  // Legacy / pre-S3 outline servers hand back a relative `/api/files.create`
  // URL here instead of a real S3 presigned POST. `files.create` is
  // cookie-only auth, so a Bearer-token PUT will always 401/403. Detect the
  // legacy URL up front and surface a clear hint.
  if (isLegacyFilesCreateUploadUrl(uploadUrl)) {
    return textResult({
      error:
        "dev wiki is using the legacy files.create endpoint which requires a browser session cookie. " +
        "path mode is not supported on this outline instance; use `url` mode or upload via the outline web UI.",
      hint:
        "Modern outline versions (post S3 migration) expose a real S3 presigned POST URL here. " +
        "This dev wiki is on the legacy files.create flow. To upload a local file: " +
        "first publish it somewhere Bearer-fetchable (e.g. your own S3 / OSS / a public pastebin), " +
        "then call `outline_attachment_upload {url: <public_url>, name, documentId}`.",
    });
  }

  // Step 2: PUT to S3. S3 presigned POST expects every entry in `form`
  // to appear in the multipart body BEFORE the `file` field, in the
  // same order they were issued. Object.entries preserves insertion order.
  try {
    const fd = new FormData();
    for (const [k, v] of Object.entries(form)) {
      if (typeof v === "string") fd.append(k, v);
    }
    fd.append("file", new Blob([new Uint8Array(buffer)], { type: contentType }), args.name);
    const res = await fetch(uploadUrl, { method: "POST", body: fd });
    if (!res.ok) {
      const text = await res.text();
      const snippet = text.length > 500 ? `${text.slice(0, 500)}…` : text;
      throw new Error(`S3 PUT failed: HTTP ${res.status} ${res.statusText}: ${snippet}`);
    }
  } catch (err) {
    return textResult({ error: `attachment S3 PUT (step 2) failed: ${(err).message}` });
  }

  return textResult({
    ok: true,
    method: "attachments.create (S3 presigned)",
    request: { name: args.name, contentType, size, documentId, preset, path },
    attachment: attachment ?? null,
    summary: attachment
      ? { id: attachment.id, name: args.name, contentType, size, url: attachment.url ?? null }
      : null,
  });
}

function isLegacyFilesCreateUploadUrl(uploadUrl: string): boolean {
  if (uploadUrl.startsWith("/api/files.create")) return true;
  try {
    return new URL(uploadUrl).pathname === "/api/files.create";
  } catch {
    return false;
  }
}

// --- helpers ---

async function outlineFetch(
  cfg: { apiToken: string; endpoint: string },
  action: string,
  body: Record<string, unknown>,
) {
  const url = `${cfg.endpoint.replace(/\/+$/, "")}/${action}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.apiToken}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Outline API ${res.status}: ${errText.slice(0, 300)}`);
  }
  return res.json();
}

/**
 * Read the current markdown body of a document (CP-3689).
 *
 * Mirrors src/index.ts `fetchDocText` — the patch guardrail needs the body
 * before the write (anchor preflight) and after it (read-back verification).
 */
async function fetchDocText(
  cfg: { apiToken: string; endpoint: string },
  id: string,
): Promise<string> {
  const data = await outlineFetch(cfg, "documents.info", { id });
  const text = data?.data?.text;
  if (typeof text !== "string") {
    throw new Error("documents.info returned no text for the document");
  }
  return text;
}

function textResult(data: Record<string, unknown>): { content: { type: string; text: string }[]; details: Record<string, unknown>; isError: boolean } {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], details: data, isError: data?.error ? true : false };
}

// CP-3752: pagination / ID normalization now lives in
// `src/param-normalize.ts` and is shared with the native tool path
// (`src/index.ts`) so the two call paths cannot drift.

// CP-2379 trim helpers — mirror src/index.ts `trimDocBody` / `trimSearchHit`
// so the CLI and native tool produce byte-for-byte identical response shapes.
// Navigation metadata kept: id, title, url, urlId, collectionId, updatedAt,
// archivedAt (CP-2559 — null for live docs, ISO timestamp for archived).
// `text` (full markdown body) is the only field stripped.
const TRIMMED_DOC_FIELDS = ["id", "title", "url", "urlId", "collectionId", "updatedAt", "archivedAt"];

function trimDocBody(doc) {
  if (!doc || typeof doc !== "object") return null;
  const out = {};
  for (const key of TRIMMED_DOC_FIELDS) {
    const v = doc[key];
    if (v !== undefined) out[key] = v;
  }
  return out;
}

function trimSearchHit(hit) {
  if (!hit || typeof hit !== "object") return null;
  return {
    ranking: hit.ranking,
    context: hit.context,
    document: trimDocBody(hit.document),
  };
}

// CP-2395: request-echo trim helpers — mirror src/index.ts
// `trimCreateRequest` / `trimUpdateRequest` so the CLI and native tool produce
// byte-for-byte identical `request` shapes (CP-2060 parity contract).
// Strip the full markdown body (`text`) plus other heavy input fields
// (`collectionId`, `parentDocumentId`, `publish`, `editMode`) — keep only
// the nav-level breadcrumb: {title} for create, {id[, title]} for update.
function trimCreateRequest(body) {
  if (!body || typeof body !== "object") return {};
  return { title: body.title };
}

function trimUpdateRequest(body) {
  if (!body || typeof body !== "object") return {};
  const out = { id: body.id };
  if (typeof body.title === "string") out.title = body.title;
  return out;
}

// Mirrors index.ts verifyCreatedDocument: confirm data.id via documents.info.
async function verifyCreatedDocument(
  cfg: { apiToken: string; endpoint: string },
  id: string,
): Promise<void> {
  const info = await outlineFetch(cfg, "documents.info", { id });
  const verifiedId = info?.data?.id;
  if (typeof verifiedId !== "string" || verifiedId.length === 0) {
    throw new Error("documents.info returned empty data");
  }
}

// Mirrors index.ts writeChangelog: best-effort write of `changelog` into the
// latest revision's `name` field via revisions.list + revisions.update.
// Returns {ok: true} on success, {warning: string} on failure (caller decides
// whether to surface the warning vs hard-fail based on strictChangelog).
async function writeChangelog(
  documentId: string,
  changelog: string,
  cfg: { apiToken: string; endpoint: string },
): Promise<{ ok: true } | { warning: string }> {
  let listed;
  try {
    listed = await outlineFetch(cfg, "revisions.list", {
      documentId,
      limit: 1,
      direction: "DESC",
    });
  } catch (err) {
    return {
      warning: `changelog write skipped: revisions.list failed: ${(err).message}`,
    };
  }
  const latest = listed?.data?.[0];
  if (!latest || typeof latest.id !== "string") {
    return {
      warning:
        "changelog write skipped: revisions.list returned no revisions for the updated document.",
    };
  }
  try {
    await outlineFetch(cfg, "revisions.update", {
      id: latest.id,
      name: changelog,
    });
    return { ok: true };
  } catch (err) {
    return {
      warning: `changelog write skipped: revisions.update failed for revision ${latest.id}: ${(err).message}`,
    };
  }
}

function validCategories() {
  return ["doc", "collection", "search", "attachment"];
}

function printUsage() {
  const cats = validCategories().join(" | ");
  console.error([
    "Usage: outline-tool <method> '<args-json>'",
    "",
    `Categories: ${cats}`,
    "",
    "Methods (15, 100% aligned with OpenClaw native tools (named tools) — outline_* tool names or short names both accepted):",
    "  native tool name   short name",
    "  outline_doc_list        doc.list",
    "  outline_doc_get         doc.get",
    "  outline_doc_create      doc.create",
    "  outline_doc_update      doc.update",
    "  outline_doc_delete      doc.delete",
    "  outline_doc_archive     doc.archive",
    "  outline_doc_restore     doc.restore",
    "  outline_doc_move        doc.move",
    "  outline_search_query    search.query",
    "  outline_collection_list        collection.list",
    "  outline_collection_documents    collection.documents",
    "  outline_collection_create       collection.create",
    "  outline_collection_update       collection.update",
    "  outline_rev_log         doc.rev_log",
    "  outline_attachment_upload       attachment.upload",
    "",
    "Examples:",
    '  outline-tool doc.list \'{"limit":2}\'',
    '  outline-tool outline_doc_get \'{"id":"..."}\'',
    '  outline-tool outline_search_query \'{"query":"redis sentinel"}\'',
    '  outline-tool outline_rev_log \'{"documentId":"...","limit":5}\'',
    '  outline-tool attachment.upload \'{"name":"x.png","url":"https://...","preset":"documentAttachment"}\'',
    "",
    "Env (same as OpenClaw plugin):",
    "  OUTLINE_API_TOKEN    Bearer token (required)",
    "  OUTLINE_ENDPOINT     API endpoint, e.g. https://your-outline.example.com/api (required)",
    "",
    "Exit codes: 0=ok, 2=parse, 3=dispatch, 4=shape, 5=biz error",
  ].join("\n"));
}

// Only auto-run main() when invoked as a CLI binary (not when imported for tests).
// ESM equivalent of `require.main === module`: check that this module is the
// entry point via realpath comparison of `import.meta.url` and `process.argv[1]`.
// Comparing raw URLs is unreliable under standard npm installation paths —
// `node_modules/.bin/<bin>` (and global installs / npx) invoke the CLI through
// a symlink. Under Node ESM, `import.meta.url` is resolved to the realpath of
// the module file, while `process.argv[1]` is the symlink path the user typed.
// A raw URL comparison would always fail under symlink invocation, leaving
// `main()` unrun and the CLI exiting 0 with zero output (silent failure).
const isCliEntry = (() => {
  try {
    const argv1 = process.argv[1];
    if (!argv1) return false;
    const argvReal = fs.realpathSync(argv1);
    const moduleReal = fs.realpathSync(fileURLToPath(import.meta.url));
    return argvReal === moduleReal;
  } catch {
    // Fallback: plain URL comparison (works when argv1 and this module are
    // both accessed by the same path — e.g. `node dist/cli.js` directly,
    // or when argv1 is not a path at all in some test runners).
    try {
      return import.meta.url === pathToFileURL(process.argv[1]).href;
    } catch {
      return false;
    }
  }
})();
if (isCliEntry) {
  main().catch((e) => {
    console.error(`outline-tool: fatal: ${(e).message}`);
    process.exit(99);
  });
}

// Exported for parity tests (tests/cli-vs-mcp-parity.test.ts). Do NOT export as a
// public API — these are internal dispatchers, not stable contract. Internal
// export is allowed because cli.ts has @ts-nocheck (TS surface is not part of
// the package's published API).
export {
  dispatch,
  dispatchDoc,
  dispatchCollection,
  dispatchSearch,
  dispatchAttachment,
  outlineFetch,
  trimDocBody,
  trimSearchHit,
  trimCreateRequest,
  trimUpdateRequest,
  verifyCreatedDocument,
  writeChangelog,
  textResult,
};
