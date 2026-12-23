/**
 * @file server/storage/sqliteRelationalCodec.ts
 * @description 纯关系型 Per-Component SQLite3 读写编解码器（零 `data_json`、零 `blueprint_json`、零 `extra_json`）。
 *
 * 将画布实体拆解为规范化的关系表行与标量列：
 * - `nodes` + `node_ports` + `node_buttons` + `node_blocks` + `node_block_props` + `node_vars` + `node_workflow` + `node_extra_attrs`
 * - `annotations` + `annotation_acl` + `annotation_extra_attrs`
 * - `edges` + `edge_control_points` + `edge_extra_attrs`
 * - `entity_field_revs`、`room_meta`、`room_meta_attrs`、`room_cordis_plugins`、`room_cordis_plugin_config`
 * - `room_history` + `room_history_fields`
 */

import crypto from 'node:crypto';
import { isPlainRecord } from '../../src/core/boundarySchemas';
import type { RoomEntityKind } from './storageTypes';

export interface MinimalSqliteStatement {
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
  run(...params: unknown[]): { changes?: number };
}

export interface MinimalSqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): MinimalSqliteStatement;
  close(): void;
}

export type TypedValType = 'string' | 'number' | 'boolean' | 'null' | 'structured';

export function encodeTypedVal(val: unknown): { valType: TypedValType; valText: string } {
  if (val === null || val === undefined) return { valType: 'null', valText: '' };
  if (typeof val === 'string') return { valType: 'string', valText: val };
  if (typeof val === 'number') return { valType: 'number', valText: Number.isFinite(val) ? String(val) : '0' };
  if (typeof val === 'boolean') return { valType: 'boolean', valText: val ? '1' : '0' };
  return { valType: 'structured', valText: JSON.stringify(val) };
}

export function decodeTypedVal(valType: string, valText: string): unknown {
  if (valType === 'null') return null;
  if (valType === 'string') return valText;
  if (valType === 'number') {
    const n = Number(valText);
    return Number.isFinite(n) ? n : 0;
  }
  if (valType === 'boolean') return valText === '1' || valText === 'true';
  try {
    return JSON.parse(valText) as unknown;
  } catch {
    return valText;
  }
}

function toOptNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function toOptStr(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function toOptBoolInt(v: unknown): number | null {
  return typeof v === 'boolean' ? (v ? 1 : 0) : null;
}

function fromOptBoolInt(v: unknown): boolean | undefined {
  if (v === null || v === undefined) return undefined;
  return Number(v) !== 0;
}

const NODE_KNOWN_KEYS = new Set([
  'id', 'x', 'y', 'width', 'height', 'title', 'body', 'category', 'color', 'script',
  'locked', 'dataLocked', 'danglingPlug', 'singleEdgePerPort', 'rev', 'cid',
  'defaultVars', 'workflow', 'buttons', 'inputPorts', 'outputPorts', 'fieldRevs',
]);

const ANN_KNOWN_KEYS = new Set([
  'id', 'kind', 'x', 'y', 'width', 'height', 'text', 'fontSize', 'color', 'bgColor',
  'bgOpacity', 'shape', 'imageUrl', 'weight', 'nonInteractive', 'acl', 'rev', 'cid', 'fieldRevs',
]);

const EDGE_KNOWN_KEYS = new Set([
  'id', 'source', 'target', 'sourceHandle', 'targetHandle', 'name', 'label', 'dangling',
  'danglingEnd', 'color', 'dashed', 'strokeStyle', 'strokeWidth', 'pathType', 'animated',
  'bidirectional', 'controlPoints', 'rev', 'cid', 'fieldRevs',
]);

function writeFieldRevs(
  db: MinimalSqliteDatabase,
  entityKind: RoomEntityKind,
  entityId: string,
  fieldRevs: unknown
): void {
  db.prepare('DELETE FROM entity_field_revs WHERE entity_kind = ? AND entity_id = ?').run(entityKind, entityId);
  if (!isPlainRecord(fieldRevs)) return;
  const stmt = db.prepare(
    'INSERT OR REPLACE INTO entity_field_revs (entity_kind, entity_id, field_name, rev, cid) VALUES (?, ?, ?, ?, ?)'
  );
  for (const [field, stamp] of Object.entries(fieldRevs)) {
    if (!isPlainRecord(stamp)) continue;
    const rev = typeof stamp.rev === 'number' && Number.isFinite(stamp.rev) ? Math.floor(stamp.rev) : 0;
    const cid = typeof stamp.cid === 'string' ? stamp.cid : '';
    stmt.run(entityKind, entityId, field, rev, cid);
  }
}

export function deleteNodeRelational(db: MinimalSqliteDatabase, nodeId: string): void {
  db.prepare('DELETE FROM nodes WHERE id = ?').run(nodeId);
  db.prepare('DELETE FROM node_ports WHERE node_id = ?').run(nodeId);
  db.prepare('DELETE FROM node_buttons WHERE node_id = ?').run(nodeId);
  db.prepare('DELETE FROM node_blocks WHERE node_id = ?').run(nodeId);
  db.prepare('DELETE FROM node_block_props WHERE node_id = ?').run(nodeId);
  db.prepare('DELETE FROM node_vars WHERE node_id = ?').run(nodeId);
  db.prepare('DELETE FROM node_workflow WHERE node_id = ?').run(nodeId);
  db.prepare('DELETE FROM node_extra_attrs WHERE node_id = ?').run(nodeId);
  db.prepare("DELETE FROM entity_field_revs WHERE entity_kind = 'node' AND entity_id = ?").run(nodeId);
}

export function upsertNodeRelational(
  db: MinimalSqliteDatabase,
  nodeId: string,
  rec: Record<string, unknown>,
  now: string
): void {
  const rev = typeof rec.rev === 'number' && Number.isFinite(rec.rev) ? Math.floor(rec.rev) : 0;
  const cid = typeof rec.cid === 'string' ? rec.cid : '';

  db.prepare(
    `INSERT OR REPLACE INTO nodes (
      id, x, y, width, height, title, body, category, color, script,
      locked, data_locked, dangling_plug, single_edge_per_port, rev, cid, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    nodeId,
    toOptNum(rec.x),
    toOptNum(rec.y),
    toOptNum(rec.width),
    toOptNum(rec.height),
    toOptStr(rec.title),
    toOptStr(rec.body),
    toOptStr(rec.category),
    toOptStr(rec.color),
    toOptStr(rec.script),
    toOptBoolInt(rec.locked),
    toOptBoolInt(rec.dataLocked),
    toOptBoolInt(rec.danglingPlug),
    toOptBoolInt(rec.singleEdgePerPort),
    rev,
    cid,
    now
  );

  // node_ports (inputPorts & outputPorts)
  db.prepare('DELETE FROM node_ports WHERE node_id = ?').run(nodeId);
  const portStmt = db.prepare(
    'INSERT INTO node_ports (node_id, direction, seq, port_id, label) VALUES (?, ?, ?, ?, ?)'
  );
  if (Array.isArray(rec.inputPorts)) {
    rec.inputPorts.forEach((p, idx) => {
      if (!isPlainRecord(p) || typeof p.id !== 'string') return;
      portStmt.run(nodeId, 'in', idx, p.id, toOptStr(p.label));
    });
  }
  if (Array.isArray(rec.outputPorts)) {
    rec.outputPorts.forEach((p, idx) => {
      if (!isPlainRecord(p) || typeof p.id !== 'string') return;
      portStmt.run(nodeId, 'out', idx, p.id, toOptStr(p.label));
    });
  }

  // node_buttons
  db.prepare('DELETE FROM node_buttons WHERE node_id = ?').run(nodeId);
  if (Array.isArray(rec.buttons)) {
    const btnStmt = db.prepare(
      `INSERT INTO node_buttons (
        node_id, seq, button_id, label, variant, action_type, code, proxy_url, proxy_method, proxy_body, use_proxy
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    rec.buttons.forEach((b, idx) => {
      if (!isPlainRecord(b) || typeof b.id !== 'string') return;
      btnStmt.run(
        nodeId,
        idx,
        b.id,
        typeof b.label === 'string' ? b.label : '',
        toOptStr(b.variant),
        typeof b.actionType === 'string' ? b.actionType : 'script',
        toOptStr(b.code),
        toOptStr(b.proxyUrl),
        toOptStr(b.proxyMethod),
        toOptStr(b.proxyBody),
        toOptBoolInt(b.useProxy)
      );
    });
  }

  // node_blocks & node_block_props (from defaultVars.contents) + node_vars (all other defaultVars)
  db.prepare('DELETE FROM node_blocks WHERE node_id = ?').run(nodeId);
  db.prepare('DELETE FROM node_block_props WHERE node_id = ?').run(nodeId);
  db.prepare('DELETE FROM node_vars WHERE node_id = ?').run(nodeId);
  if (isPlainRecord(rec.defaultVars)) {
    const blockStmt = db.prepare(
      'INSERT INTO node_blocks (node_id, row_idx, col_idx, is_row_array, block_id, block_type) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const propStmt = db.prepare(
      'INSERT INTO node_block_props (node_id, row_idx, col_idx, prop_key, val_type, val_text) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const varStmt = db.prepare(
      'INSERT INTO node_vars (node_id, var_key, val_type, val_text) VALUES (?, ?, ?, ?)'
    );

    const writeBlock = (rowIdx: number, colIdx: number, isRowArr: number, blk: Record<string, unknown>) => {
      const blockType = typeof blk.type === 'string' ? blk.type : 'custom';
      const blockId = typeof blk.id === 'string' ? blk.id : null;
      blockStmt.run(nodeId, rowIdx, colIdx, isRowArr, blockId, blockType);
      for (const [pk, pv] of Object.entries(blk)) {
        if (pk === 'type' || pk === 'id' || pv === undefined) continue;
        const enc = encodeTypedVal(pv);
        propStmt.run(nodeId, rowIdx, colIdx, pk, enc.valType, enc.valText);
      }
    };

    for (const [vk, vv] of Object.entries(rec.defaultVars)) {
      if (vv === undefined) continue;
      if (vk === 'contents' && Array.isArray(vv)) {
        if (vv.length === 0) {
          // 显式保留空 contents 数组标记
          varStmt.run(nodeId, '__contents_empty__', 'boolean', '1');
        } else {
          vv.forEach((item, rIdx) => {
            if (Array.isArray(item)) {
              item.forEach((sub, cIdx) => {
                if (isPlainRecord(sub)) writeBlock(rIdx, cIdx, 1, sub);
              });
            } else if (isPlainRecord(item)) {
              writeBlock(rIdx, 0, 0, item);
            }
          });
        }
        continue;
      }
      const enc = encodeTypedVal(vv);
      varStmt.run(nodeId, vk, enc.valType, enc.valText);
    }
  }

  // node_workflow
  db.prepare('DELETE FROM node_workflow WHERE node_id = ?').run(nodeId);
  if (isPlainRecord(rec.workflow)) {
    const wfStmt = db.prepare(
      'INSERT INTO node_workflow (node_id, field_key, val_type, val_text) VALUES (?, ?, ?, ?)'
    );
    const entries = Object.entries(rec.workflow).filter(([, v]) => v !== undefined);
    if (entries.length === 0) {
      wfStmt.run(nodeId, '__empty__', 'boolean', '1');
    } else {
      for (const [wk, wv] of entries) {
        const enc = encodeTypedVal(wv);
        wfStmt.run(nodeId, wk, enc.valType, enc.valText);
      }
    }
  }

  // node_extra_attrs
  db.prepare('DELETE FROM node_extra_attrs WHERE node_id = ?').run(nodeId);
  const extraStmt = db.prepare(
    'INSERT INTO node_extra_attrs (node_id, attr_key, val_type, val_text) VALUES (?, ?, ?, ?)'
  );
  for (const [k, v] of Object.entries(rec)) {
    if (NODE_KNOWN_KEYS.has(k) || v === undefined) continue;
    const enc = encodeTypedVal(v);
    extraStmt.run(nodeId, k, enc.valType, enc.valText);
  }

  writeFieldRevs(db, 'node', nodeId, rec.fieldRevs);
}

export function deleteAnnotationRelational(db: MinimalSqliteDatabase, annId: string): void {
  db.prepare('DELETE FROM annotations WHERE id = ?').run(annId);
  db.prepare('DELETE FROM annotation_acl WHERE annotation_id = ?').run(annId);
  db.prepare('DELETE FROM annotation_extra_attrs WHERE annotation_id = ?').run(annId);
  db.prepare("DELETE FROM entity_field_revs WHERE entity_kind = 'annotation' AND entity_id = ?").run(annId);
}

export function upsertAnnotationRelational(
  db: MinimalSqliteDatabase,
  annId: string,
  rec: Record<string, unknown>,
  now: string
): void {
  const rev = typeof rec.rev === 'number' && Number.isFinite(rec.rev) ? Math.floor(rec.rev) : 0;
  const cid = typeof rec.cid === 'string' ? rec.cid : '';

  db.prepare(
    `INSERT OR REPLACE INTO annotations (
      id, kind, x, y, width, height, text, font_size, color, bg_color,
      bg_opacity, shape, image_url, weight, non_interactive, rev, cid, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    annId,
    toOptStr(rec.kind),
    toOptNum(rec.x),
    toOptNum(rec.y),
    toOptNum(rec.width),
    toOptNum(rec.height),
    toOptStr(rec.text),
    toOptNum(rec.fontSize),
    toOptStr(rec.color),
    toOptStr(rec.bgColor),
    toOptNum(rec.bgOpacity),
    toOptStr(rec.shape),
    toOptStr(rec.imageUrl),
    toOptStr(rec.weight),
    toOptBoolInt(rec.nonInteractive),
    rev,
    cid,
    now
  );

  // annotation_acl
  db.prepare('DELETE FROM annotation_acl WHERE annotation_id = ?').run(annId);
  if (isPlainRecord(rec.acl)) {
    const aclStmt = db.prepare(
      'INSERT INTO annotation_acl (annotation_id, subject, can_read, can_write, can_run) VALUES (?, ?, ?, ?, ?)'
    );
    if (isPlainRecord(rec.acl.default)) {
      aclStmt.run(
        annId,
        '__default__',
        toOptBoolInt(rec.acl.default.read),
        toOptBoolInt(rec.acl.default.write),
        toOptBoolInt(rec.acl.default.run)
      );
    }
    if (isPlainRecord(rec.acl.users)) {
      for (const [user, flags] of Object.entries(rec.acl.users)) {
        if (!isPlainRecord(flags)) continue;
        aclStmt.run(
          annId,
          user,
          toOptBoolInt(flags.read),
          toOptBoolInt(flags.write),
          toOptBoolInt(flags.run)
        );
      }
    }
  }

  // annotation_extra_attrs
  db.prepare('DELETE FROM annotation_extra_attrs WHERE annotation_id = ?').run(annId);
  const extraStmt = db.prepare(
    'INSERT INTO annotation_extra_attrs (annotation_id, attr_key, val_type, val_text) VALUES (?, ?, ?, ?)'
  );
  for (const [k, v] of Object.entries(rec)) {
    if (ANN_KNOWN_KEYS.has(k) || v === undefined) continue;
    const enc = encodeTypedVal(v);
    extraStmt.run(annId, k, enc.valType, enc.valText);
  }

  writeFieldRevs(db, 'annotation', annId, rec.fieldRevs);
}

export function deleteEdgeRelational(db: MinimalSqliteDatabase, edgeId: string): void {
  db.prepare('DELETE FROM edges WHERE id = ?').run(edgeId);
  db.prepare('DELETE FROM edge_control_points WHERE edge_id = ?').run(edgeId);
  db.prepare('DELETE FROM edge_extra_attrs WHERE edge_id = ?').run(edgeId);
  db.prepare("DELETE FROM entity_field_revs WHERE entity_kind = 'edge' AND entity_id = ?").run(edgeId);
}

export function upsertEdgeRelational(
  db: MinimalSqliteDatabase,
  edgeId: string,
  rec: Record<string, unknown>,
  now: string
): void {
  const rev = typeof rec.rev === 'number' && Number.isFinite(rec.rev) ? Math.floor(rec.rev) : 0;
  const cid = typeof rec.cid === 'string' ? rec.cid : '';

  db.prepare(
    `INSERT OR REPLACE INTO edges (
      id, source, target, source_handle, target_handle, name, label, dangling, dangling_end,
      color, dashed, stroke_style, stroke_width, path_type, animated, bidirectional, rev, cid, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    edgeId,
    typeof rec.source === 'string' ? rec.source : '',
    typeof rec.target === 'string' ? rec.target : '',
    toOptStr(rec.sourceHandle),
    toOptStr(rec.targetHandle),
    toOptStr(rec.name),
    toOptStr(rec.label),
    toOptBoolInt(rec.dangling),
    toOptStr(rec.danglingEnd),
    toOptStr(rec.color),
    toOptBoolInt(rec.dashed),
    toOptStr(rec.strokeStyle),
    toOptNum(rec.strokeWidth),
    toOptStr(rec.pathType),
    toOptBoolInt(rec.animated),
    toOptBoolInt(rec.bidirectional),
    rev,
    cid,
    now
  );

  // edge_control_points
  db.prepare('DELETE FROM edge_control_points WHERE edge_id = ?').run(edgeId);
  if (Array.isArray(rec.controlPoints)) {
    const cpStmt = db.prepare(
      'INSERT INTO edge_control_points (edge_id, seq, x, y) VALUES (?, ?, ?, ?)'
    );
    rec.controlPoints.forEach((pt, idx) => {
      if (!isPlainRecord(pt) || typeof pt.x !== 'number' || typeof pt.y !== 'number') return;
      cpStmt.run(edgeId, idx, pt.x, pt.y);
    });
  }

  // edge_extra_attrs
  db.prepare('DELETE FROM edge_extra_attrs WHERE edge_id = ?').run(edgeId);
  const extraStmt = db.prepare(
    'INSERT INTO edge_extra_attrs (edge_id, attr_key, val_type, val_text) VALUES (?, ?, ?, ?)'
  );
  for (const [k, v] of Object.entries(rec)) {
    if (EDGE_KNOWN_KEYS.has(k) || v === undefined) continue;
    const enc = encodeTypedVal(v);
    extraStmt.run(edgeId, k, enc.valType, enc.valText);
  }

  writeFieldRevs(db, 'edge', edgeId, rec.fieldRevs);
}

export function writeRoomEnvelopeRelational(
  db: MinimalSqliteDatabase,
  blueprint: Record<string, unknown>
): { bpVersion: number; chunkSize: number } {
  const bpVersion =
    typeof blueprint.version === 'number' && Number.isFinite(blueprint.version) ? Math.floor(blueprint.version) : 1;
  const chunkSize =
    typeof blueprint.chunkSize === 'number' && Number.isFinite(blueprint.chunkSize)
      ? Math.floor(blueprint.chunkSize)
      : 512;

  db.prepare('DELETE FROM room_meta_attrs').run();
  const attrStmt = db.prepare(
    'INSERT INTO room_meta_attrs (attr_key, val_type, val_text) VALUES (?, ?, ?)'
  );
  for (const [k, v] of Object.entries(blueprint)) {
    if (
      k === 'version' ||
      k === 'chunkSize' ||
      k === 'nodes' ||
      k === 'annotations' ||
      k === 'edges' ||
      k === 'cordisPlugins' ||
      v === undefined
    ) {
      continue;
    }
    const enc = encodeTypedVal(v);
    attrStmt.run(k, enc.valType, enc.valText);
  }

  db.prepare('DELETE FROM room_cordis_plugins').run();
  db.prepare('DELETE FROM room_cordis_plugin_config').run();
  if (Array.isArray(blueprint.cordisPlugins)) {
    const plugStmt = db.prepare('INSERT INTO room_cordis_plugins (seq, name, enabled) VALUES (?, ?, ?)');
    const cfgStmt = db.prepare(
      'INSERT INTO room_cordis_plugin_config (plugin_seq, cfg_key, val_type, val_text) VALUES (?, ?, ?, ?)'
    );
    blueprint.cordisPlugins.forEach((p, idx) => {
      if (!isPlainRecord(p) || typeof p.name !== 'string') return;
      plugStmt.run(idx, p.name, toOptBoolInt(p.enabled));
      if (isPlainRecord(p.config)) {
        for (const [ck, cv] of Object.entries(p.config)) {
          if (cv === undefined) continue;
          const enc = encodeTypedVal(cv);
          cfgStmt.run(idx, ck, enc.valType, enc.valText);
        }
      }
    });
  }

  return { bpVersion, chunkSize };
}

export function readBlueprintRelational(
  db: MinimalSqliteDatabase,
  bpVersion: number,
  chunkSize: number
): Record<string, unknown> {
  const result: Record<string, unknown> = {
    version: bpVersion,
    chunkSize,
    nodes: {},
    annotations: {},
    edges: {},
  };

  // room_meta_attrs
  for (const row of db.prepare('SELECT attr_key, val_type, val_text FROM room_meta_attrs').all()) {
    result[String(row.attr_key)] = decodeTypedVal(String(row.val_type), String(row.val_text));
  }

  // room_cordis_plugins
  const plugRows = db.prepare('SELECT seq, name, enabled FROM room_cordis_plugins ORDER BY seq ASC').all();
  if (plugRows.length > 0) {
    const cfgBySeq = new Map<number, Record<string, unknown>>();
    for (const cr of db
      .prepare('SELECT plugin_seq, cfg_key, val_type, val_text FROM room_cordis_plugin_config')
      .all()) {
      const seq = Number(cr.plugin_seq);
      let cfg = cfgBySeq.get(seq);
      if (!cfg) {
        cfg = {};
        cfgBySeq.set(seq, cfg);
      }
      cfg[String(cr.cfg_key)] = decodeTypedVal(String(cr.val_type), String(cr.val_text));
    }
    result.cordisPlugins = plugRows.map((pr) => {
      const entry: Record<string, unknown> = { name: String(pr.name) };
      const en = fromOptBoolInt(pr.enabled);
      if (en !== undefined) entry.enabled = en;
      const cfg = cfgBySeq.get(Number(pr.seq));
      if (cfg) entry.config = cfg;
      return entry;
    });
  }

  // Preload fieldRevs grouped by kind -> entityId
  const fieldRevsByKind: Record<RoomEntityKind, Map<string, Record<string, { rev: number; cid: string }>>> = {
    node: new Map(),
    annotation: new Map(),
    edge: new Map(),
  };
  for (const fr of db.prepare('SELECT entity_kind, entity_id, field_name, rev, cid FROM entity_field_revs').all()) {
    const kind = String(fr.entity_kind) as RoomEntityKind;
    const map = fieldRevsByKind[kind];
    if (!map) continue;
    const eid = String(fr.entity_id);
    let rec = map.get(eid);
    if (!rec) {
      rec = {};
      map.set(eid, rec);
    }
    rec[String(fr.field_name)] = { rev: Number(fr.rev) || 0, cid: String(fr.cid || '') };
  }

  // Assemble nodes from per-component tables
  const portsByNode = new Map<string, { in: Array<Record<string, unknown>>; out: Array<Record<string, unknown>> }>();
  for (const pr of db
    .prepare('SELECT node_id, direction, port_id, label FROM node_ports ORDER BY node_id, direction, seq ASC')
    .all()) {
    const nid = String(pr.node_id);
    let bucket = portsByNode.get(nid);
    if (!bucket) {
      bucket = { in: [], out: [] };
      portsByNode.set(nid, bucket);
    }
    const spec: Record<string, unknown> = { id: String(pr.port_id) };
    if (pr.label !== null && pr.label !== undefined) spec.label = String(pr.label);
    if (pr.direction === 'in') bucket.in.push(spec);
    else bucket.out.push(spec);
  }

  const buttonsByNode = new Map<string, Array<Record<string, unknown>>>();
  for (const br of db.prepare('SELECT * FROM node_buttons ORDER BY node_id, seq ASC').all()) {
    const nid = String(br.node_id);
    let list = buttonsByNode.get(nid);
    if (!list) {
      list = [];
      buttonsByNode.set(nid, list);
    }
    const btn: Record<string, unknown> = {
      id: String(br.button_id),
      label: String(br.label),
      actionType: String(br.action_type),
    };
    if (br.variant !== null && br.variant !== undefined) btn.variant = String(br.variant);
    if (br.code !== null && br.code !== undefined) btn.code = String(br.code);
    if (br.proxy_url !== null && br.proxy_url !== undefined) btn.proxyUrl = String(br.proxy_url);
    if (br.proxy_method !== null && br.proxy_method !== undefined) btn.proxyMethod = String(br.proxy_method);
    if (br.proxy_body !== null && br.proxy_body !== undefined) btn.proxyBody = String(br.proxy_body);
    const up = fromOptBoolInt(br.use_proxy);
    if (up !== undefined) btn.useProxy = up;
    list.push(btn);
  }

  const blockPropsByKey = new Map<string, Record<string, unknown>>();
  for (const bpr of db
    .prepare('SELECT node_id, row_idx, col_idx, prop_key, val_type, val_text FROM node_block_props')
    .all()) {
    const key = `${String(bpr.node_id)}\0${Number(bpr.row_idx)}\0${Number(bpr.col_idx)}`;
    let props = blockPropsByKey.get(key);
    if (!props) {
      props = {};
      blockPropsByKey.set(key, props);
    }
    props[String(bpr.prop_key)] = decodeTypedVal(String(bpr.val_type), String(bpr.val_text));
  }

  const blocksByNode = new Map<string, unknown[]>();
  const rowArraysByNode = new Map<string, Map<number, { isArr: boolean; items: Array<Record<string, unknown>> }>>();
  for (const blr of db
    .prepare('SELECT node_id, row_idx, col_idx, is_row_array, block_id, block_type FROM node_blocks ORDER BY node_id, row_idx ASC, col_idx ASC')
    .all()) {
    const nid = String(blr.node_id);
    const rIdx = Number(blr.row_idx);
    const cIdx = Number(blr.col_idx);
    const blk: Record<string, unknown> = { type: String(blr.block_type) };
    if (blr.block_id !== null && blr.block_id !== undefined) blk.id = String(blr.block_id);
    const extraProps = blockPropsByKey.get(`${nid}\0${rIdx}\0${cIdx}`);
    if (extraProps) Object.assign(blk, extraProps);

    let rowsMap = rowArraysByNode.get(nid);
    if (!rowsMap) {
      rowsMap = new Map();
      rowArraysByNode.set(nid, rowsMap);
    }
    let rowEntry = rowsMap.get(rIdx);
    if (!rowEntry) {
      rowEntry = { isArr: Number(blr.is_row_array) !== 0, items: [] };
      rowsMap.set(rIdx, rowEntry);
    }
    rowEntry.items.push(blk);
  }
  for (const [nid, rowsMap] of rowArraysByNode.entries()) {
    const sortedRows = Array.from(rowsMap.entries()).sort((a, b) => a[0] - b[0]);
    blocksByNode.set(
      nid,
      sortedRows.map(([, entry]) => (entry.isArr ? entry.items : entry.items[0]))
    );
  }

  const varsByNode = new Map<string, Record<string, unknown>>();
  for (const vr of db.prepare('SELECT node_id, var_key, val_type, val_text FROM node_vars').all()) {
    const nid = String(vr.node_id);
    let vars = varsByNode.get(nid);
    if (!vars) {
      vars = {};
      varsByNode.set(nid, vars);
    }
    const vk = String(vr.var_key);
    if (vk === '__contents_empty__') {
      vars.contents = [];
    } else {
      vars[vk] = decodeTypedVal(String(vr.val_type), String(vr.val_text));
    }
  }

  const wfByNode = new Map<string, Record<string, unknown>>();
  for (const wr of db.prepare('SELECT node_id, field_key, val_type, val_text FROM node_workflow').all()) {
    const nid = String(wr.node_id);
    let wf = wfByNode.get(nid);
    if (!wf) {
      wf = {};
      wfByNode.set(nid, wf);
    }
    const fk = String(wr.field_key);
    if (fk !== '__empty__') {
      wf[fk] = decodeTypedVal(String(wr.val_type), String(wr.val_text));
    }
  }

  const extraByNode = new Map<string, Record<string, unknown>>();
  for (const er of db.prepare('SELECT node_id, attr_key, val_type, val_text FROM node_extra_attrs').all()) {
    const nid = String(er.node_id);
    let ex = extraByNode.get(nid);
    if (!ex) {
      ex = {};
      extraByNode.set(nid, ex);
    }
    ex[String(er.attr_key)] = decodeTypedVal(String(er.val_type), String(er.val_text));
  }

  const nodesMap = result.nodes as Record<string, unknown>;
  for (const nr of db.prepare('SELECT * FROM nodes').all()) {
    const nid = String(nr.id);
    const node: Record<string, unknown> = { id: nid };
    if (nr.x !== null && nr.x !== undefined) node.x = Number(nr.x);
    if (nr.y !== null && nr.y !== undefined) node.y = Number(nr.y);
    if (nr.width !== null && nr.width !== undefined) node.width = Number(nr.width);
    if (nr.height !== null && nr.height !== undefined) node.height = Number(nr.height);
    if (nr.title !== null && nr.title !== undefined) node.title = String(nr.title);
    if (nr.body !== null && nr.body !== undefined) node.body = String(nr.body);
    if (nr.category !== null && nr.category !== undefined) node.category = String(nr.category);
    if (nr.color !== null && nr.color !== undefined) node.color = String(nr.color);
    if (nr.script !== null && nr.script !== undefined) node.script = String(nr.script);
    const locked = fromOptBoolInt(nr.locked);
    if (locked !== undefined) node.locked = locked;
    const dataLocked = fromOptBoolInt(nr.data_locked);
    if (dataLocked !== undefined) node.dataLocked = dataLocked;
    const danglingPlug = fromOptBoolInt(nr.dangling_plug);
    if (danglingPlug !== undefined) node.danglingPlug = danglingPlug;
    const singleEdge = fromOptBoolInt(nr.single_edge_per_port);
    if (singleEdge !== undefined) node.singleEdgePerPort = singleEdge;
    node.rev = Number(nr.rev) || 0;
    node.cid = String(nr.cid || '');

    const vars = varsByNode.get(nid);
    const contents = blocksByNode.get(nid);
    if (vars || contents) {
      const mergedVars: Record<string, unknown> = { ...(vars ?? {}) };
      if (contents) mergedVars.contents = contents;
      node.defaultVars = mergedVars;
    }
    const wf = wfByNode.get(nid);
    if (wf) node.workflow = wf;
    const btns = buttonsByNode.get(nid);
    if (btns && btns.length > 0) node.buttons = btns;
    const ports = portsByNode.get(nid);
    if (ports?.in.length) node.inputPorts = ports.in;
    if (ports?.out.length) node.outputPorts = ports.out;
    const ex = extraByNode.get(nid);
    if (ex) Object.assign(node, ex);
    const frevs = fieldRevsByKind.node.get(nid);
    if (frevs) node.fieldRevs = frevs;

    nodesMap[nid] = node;
  }

  // Assemble annotations
  const aclByAnn = new Map<string, { default?: Record<string, boolean>; users?: Record<string, Record<string, boolean>> }>();
  for (const ar of db.prepare('SELECT annotation_id, subject, can_read, can_write, can_run FROM annotation_acl').all()) {
    const aid = String(ar.annotation_id);
    let acl = aclByAnn.get(aid);
    if (!acl) {
      acl = {};
      aclByAnn.set(aid, acl);
    }
    const flags: Record<string, boolean> = {};
    const cr = fromOptBoolInt(ar.can_read);
    const cw = fromOptBoolInt(ar.can_write);
    const crun = fromOptBoolInt(ar.can_run);
    if (cr !== undefined) flags.read = cr;
    if (cw !== undefined) flags.write = cw;
    if (crun !== undefined) flags.run = crun;
    const subj = String(ar.subject);
    if (subj === '__default__') {
      acl.default = flags;
    } else {
      if (!acl.users) acl.users = {};
      acl.users[subj] = flags;
    }
  }

  const extraByAnn = new Map<string, Record<string, unknown>>();
  for (const er of db.prepare('SELECT annotation_id, attr_key, val_type, val_text FROM annotation_extra_attrs').all()) {
    const aid = String(er.annotation_id);
    let ex = extraByAnn.get(aid);
    if (!ex) {
      ex = {};
      extraByAnn.set(aid, ex);
    }
    ex[String(er.attr_key)] = decodeTypedVal(String(er.val_type), String(er.val_text));
  }

  const annsMap = result.annotations as Record<string, unknown>;
  for (const ar of db.prepare('SELECT * FROM annotations').all()) {
    const aid = String(ar.id);
    const ann: Record<string, unknown> = { id: aid };
    if (ar.kind !== null && ar.kind !== undefined) ann.kind = String(ar.kind);
    if (ar.x !== null && ar.x !== undefined) ann.x = Number(ar.x);
    if (ar.y !== null && ar.y !== undefined) ann.y = Number(ar.y);
    if (ar.width !== null && ar.width !== undefined) ann.width = Number(ar.width);
    if (ar.height !== null && ar.height !== undefined) ann.height = Number(ar.height);
    if (ar.text !== null && ar.text !== undefined) ann.text = String(ar.text);
    if (ar.font_size !== null && ar.font_size !== undefined) ann.fontSize = Number(ar.font_size);
    if (ar.color !== null && ar.color !== undefined) ann.color = String(ar.color);
    if (ar.bg_color !== null && ar.bg_color !== undefined) ann.bgColor = String(ar.bg_color);
    if (ar.bg_opacity !== null && ar.bg_opacity !== undefined) ann.bgOpacity = Number(ar.bg_opacity);
    if (ar.shape !== null && ar.shape !== undefined) ann.shape = String(ar.shape);
    if (ar.image_url !== null && ar.image_url !== undefined) ann.imageUrl = String(ar.image_url);
    if (ar.weight !== null && ar.weight !== undefined) ann.weight = String(ar.weight);
    const ni = fromOptBoolInt(ar.non_interactive);
    if (ni !== undefined) ann.nonInteractive = ni;
    const acl = aclByAnn.get(aid);
    if (acl) ann.acl = acl;
    ann.rev = Number(ar.rev) || 0;
    ann.cid = String(ar.cid || '');
    const ex = extraByAnn.get(aid);
    if (ex) Object.assign(ann, ex);
    const frevs = fieldRevsByKind.annotation.get(aid);
    if (frevs) ann.fieldRevs = frevs;
    annsMap[aid] = ann;
  }

  // Assemble edges
  const cpByEdge = new Map<string, Array<{ x: number; y: number }>>();
  for (const cr of db.prepare('SELECT edge_id, x, y FROM edge_control_points ORDER BY edge_id, seq ASC').all()) {
    const eid = String(cr.edge_id);
    let pts = cpByEdge.get(eid);
    if (!pts) {
      pts = [];
      cpByEdge.set(eid, pts);
    }
    pts.push({ x: Number(cr.x), y: Number(cr.y) });
  }

  const extraByEdge = new Map<string, Record<string, unknown>>();
  for (const er of db.prepare('SELECT edge_id, attr_key, val_type, val_text FROM edge_extra_attrs').all()) {
    const eid = String(er.edge_id);
    let ex = extraByEdge.get(eid);
    if (!ex) {
      ex = {};
      extraByEdge.set(eid, ex);
    }
    ex[String(er.attr_key)] = decodeTypedVal(String(er.val_type), String(er.val_text));
  }

  const edgesMap = result.edges as Record<string, unknown>;
  for (const er of db.prepare('SELECT * FROM edges').all()) {
    const eid = String(er.id);
    const edge: Record<string, unknown> = {
      id: eid,
      source: String(er.source || ''),
      target: String(er.target || ''),
    };
    if (er.source_handle !== null && er.source_handle !== undefined) edge.sourceHandle = String(er.source_handle);
    if (er.target_handle !== null && er.target_handle !== undefined) edge.targetHandle = String(er.target_handle);
    if (er.name !== null && er.name !== undefined) edge.name = String(er.name);
    if (er.label !== null && er.label !== undefined) edge.label = String(er.label);
    const dang = fromOptBoolInt(er.dangling);
    if (dang !== undefined) edge.dangling = dang;
    if (er.dangling_end !== null && er.dangling_end !== undefined) edge.danglingEnd = String(er.dangling_end);
    if (er.color !== null && er.color !== undefined) edge.color = String(er.color);
    const dashed = fromOptBoolInt(er.dashed);
    if (dashed !== undefined) edge.dashed = dashed;
    if (er.stroke_style !== null && er.stroke_style !== undefined) edge.strokeStyle = String(er.stroke_style);
    if (er.stroke_width !== null && er.stroke_width !== undefined) edge.strokeWidth = Number(er.stroke_width);
    if (er.path_type !== null && er.path_type !== undefined) edge.pathType = String(er.path_type);
    const anim = fromOptBoolInt(er.animated);
    if (anim !== undefined) edge.animated = anim;
    const bidir = fromOptBoolInt(er.bidirectional);
    if (bidir !== undefined) edge.bidirectional = bidir;
    const pts = cpByEdge.get(eid);
    if (pts && pts.length > 0) edge.controlPoints = pts;
    edge.rev = Number(er.rev) || 0;
    edge.cid = String(er.cid || '');
    const ex = extraByEdge.get(eid);
    if (ex) Object.assign(edge, ex);
    const frevs = fieldRevsByKind.edge.get(eid);
    if (frevs) edge.fieldRevs = frevs;
    edgesMap[eid] = edge;
  }

  return result;
}

export interface HistoryFieldRow {
  entityKind: 'meta' | 'plugin' | 'node' | 'annotation' | 'edge';
  entityId: string;
  fieldPath: string;
  valType: TypedValType;
  valText: string;
}

/**
 * 将蓝图拆解为逐实体、逐组件字段的规范化历史行（零整房 JSON、零整实体 JSON）。
 */
export function decomposeBlueprintToHistoryFields(blueprint: unknown): {
  bpVersion: number;
  chunkSize: number;
  rows: HistoryFieldRow[];
  fingerprint: string;
} {
  const src = isPlainRecord(blueprint) ? blueprint : {};
  const bpVersion = typeof src.version === 'number' && Number.isFinite(src.version) ? Math.floor(src.version) : 1;
  const chunkSize =
    typeof src.chunkSize === 'number' && Number.isFinite(src.chunkSize) ? Math.floor(src.chunkSize) : 512;
  const rows: HistoryFieldRow[] = [];

  for (const [k, v] of Object.entries(src)) {
    if (k === 'version' || k === 'chunkSize' || k === 'nodes' || k === 'annotations' || k === 'edges' || v === undefined) {
      continue;
    }
    if (k === 'cordisPlugins' && Array.isArray(v)) {
      v.forEach((p, idx) => {
        if (!isPlainRecord(p)) return;
        for (const [pk, pv] of Object.entries(p)) {
          if (pv === undefined) continue;
          const enc = encodeTypedVal(pv);
          rows.push({ entityKind: 'plugin', entityId: String(idx), fieldPath: pk, ...enc });
        }
      });
      continue;
    }
    const enc = encodeTypedVal(v);
    rows.push({ entityKind: 'meta', entityId: '__root__', fieldPath: k, ...enc });
  }

  const pushCollection = (kind: 'node' | 'annotation' | 'edge', col: unknown) => {
    if (!isPlainRecord(col)) return;
    for (const [eid, rec] of Object.entries(col)) {
      if (!isPlainRecord(rec)) continue;
      for (const [fk, fv] of Object.entries(rec)) {
        if (fv === undefined) continue;
        const enc = encodeTypedVal(fv);
        rows.push({ entityKind: kind, entityId: eid, fieldPath: fk, ...enc });
      }
    }
  };

  pushCollection('node', src.nodes);
  pushCollection('annotation', src.annotations);
  pushCollection('edge', src.edges);

  rows.sort((a, b) =>
    a.entityKind !== b.entityKind
      ? a.entityKind < b.entityKind
        ? -1
        : 1
      : a.entityId !== b.entityId
        ? a.entityId < b.entityId
          ? -1
          : 1
        : a.fieldPath < b.fieldPath
          ? -1
          : a.fieldPath > b.fieldPath
            ? 1
            : 0
  );

  const hash = crypto.createHash('sha256');
  hash.update(`v:${bpVersion};c:${chunkSize}\n`);
  for (const r of rows) {
    hash.update(`${r.entityKind}|${r.entityId}|${r.fieldPath}|${r.valType}|${r.valText}\n`);
  }
  return { bpVersion, chunkSize, rows, fingerprint: hash.digest('hex') };
}

export function assembleBlueprintFromHistoryFields(
  bpVersion: number,
  chunkSize: number,
  fieldRows: Array<{
    entity_kind: string;
    entity_id: string;
    field_path: string;
    val_type: string;
    val_text: string;
  }>
): Record<string, unknown> {
  const result: Record<string, unknown> = {
    version: bpVersion,
    chunkSize,
    nodes: {},
    annotations: {},
    edges: {},
  };
  const pluginsBySeq = new Map<number, Record<string, unknown>>();

  for (const r of fieldRows) {
    const kind = String(r.entity_kind);
    const eid = String(r.entity_id);
    const fpath = String(r.field_path);
    const val = decodeTypedVal(String(r.val_type), String(r.val_text));

    if (kind === 'meta') {
      result[fpath] = val;
    } else if (kind === 'plugin') {
      const seq = Number(eid) || 0;
      let p = pluginsBySeq.get(seq);
      if (!p) {
        p = {};
        pluginsBySeq.set(seq, p);
      }
      p[fpath] = val;
    } else if (kind === 'node' || kind === 'annotation' || kind === 'edge') {
      const colName = kind === 'node' ? 'nodes' : kind === 'annotation' ? 'annotations' : 'edges';
      const col = result[colName] as Record<string, Record<string, unknown>>;
      if (!col[eid]) col[eid] = {};
      col[eid][fpath] = val;
    }
  }

  if (pluginsBySeq.size > 0) {
    result.cordisPlugins = Array.from(pluginsBySeq.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, p]) => p);
  }
  return result;
}
