/**
 * 确定性 (rev, cid) LWW-Element-Set 冲突裁决、字段级合并（fieldRevs）与增量 Diff
 */
export interface FieldStamp {
  rev: number;
  cid: string;
}

export interface VersionedRecord {
  id: string;
  rev: number;
  cid: string;
  fieldRevs?: Record<string, FieldStamp>;
}

const META_FIELDS = new Set(['id', 'rev', 'cid', 'fieldRevs']);

export function beats(
  incoming: { rev?: unknown; cid?: unknown } | null | undefined,
  current: { rev?: unknown; cid?: unknown } | null | undefined
): boolean {
  if (!incoming) return false;
  if (!current) return true;
  const ar = Number(incoming.rev) || 0;
  const cr = Number(current.rev) || 0;
  if (ar !== cr) return ar > cr;
  return String(incoming.cid || '') > String(current.cid || '');
}

/**
 * 字段级 LWW 合并：
 * 当两位协作者并发修改同一张卡片的不同字段（如 A 改 title、B 改 color）时，
 * 按各字段的 fieldRevs (rev, cid) 独立裁决，保留双方不冲突的修改，不再整卡互相覆盖。
 */
export function mergeRecordFieldsLWW<T extends VersionedRecord>(
  current: T | undefined,
  incoming: T
): { merged: T; changed: boolean } {
  if (!current) {
    return { merged: incoming, changed: true };
  }

  const curRevs = current.fieldRevs;
  const incRevs = incoming.fieldRevs;

  // 若双方均未携带 fieldRevs，退回整条记录 LWW 裁决以保持向后兼容
  if (!curRevs && !incRevs) {
    if (beats(incoming, current)) {
      return { merged: incoming, changed: true };
    }
    return { merged: current, changed: false };
  }

  const nextObj: T = { ...current };
  const nextFieldRevs: Record<string, FieldStamp> = { ...(curRevs ?? {}) };
  let changed = false;

  const curFields = new Map<string, unknown>(Object.entries(current));
  const incFields = new Map<string, unknown>(Object.entries(incoming));
  const allKeys = new Set<string>([...curFields.keys(), ...incFields.keys()]);

  const curFallback: FieldStamp = { rev: Number(current.rev) || 0, cid: String(current.cid || '') };
  const incFallback: FieldStamp = { rev: Number(incoming.rev) || 0, cid: String(incoming.cid || '') };

  for (const key of allKeys) {
    if (META_FIELDS.has(key)) continue;
    const curExists = curFields.has(key);
    const incExists = incFields.has(key);
    const curVal = curFields.get(key);
    const incVal = incFields.get(key);
    const curStamp = curRevs?.[key] ?? curFallback;
    const incStamp = incRevs?.[key] ?? incFallback;

    if (incExists && !curExists) {
      const curKeyStamp = curRevs?.[key];
      if (!curKeyStamp || beats(incStamp, curKeyStamp)) {
        Reflect.set(nextObj, key, incVal);
        nextFieldRevs[key] = incStamp;
        changed = true;
      }
      continue;
    }

    if (!incExists && curExists) {
      if (beats(incFallback, curStamp)) {
        Reflect.deleteProperty(nextObj, key);
        nextFieldRevs[key] = incFallback;
        changed = true;
      }
      continue;
    }

    // 同名字段双方都存在时，显式字段戳优先于对方的「记录级 rev 回退」：
    // computeRecordDiff() 会因别的字段变更整体抬高 rev，该抬升不能顺带覆盖
    // 远端对该字段已有的显式历史。字段缺失（墓碑）分支仍按记录级 rev 裁决。
    const curHasStamp = Boolean(curRevs?.[key]);
    const incHasStamp = Boolean(incRevs?.[key]);
    const incWins =
      curHasStamp && !incHasStamp
        ? false
        : !curHasStamp && incHasStamp
          ? true
          : beats(incStamp, curStamp);

    if (incWins) {
      if (JSON.stringify(curVal) !== JSON.stringify(incVal)) {
        Reflect.set(nextObj, key, incVal);
        changed = true;
      }
      if (!curRevs?.[key] || beats(incStamp, curRevs[key])) {
        nextFieldRevs[key] = incStamp;
      }
    } else if (!nextFieldRevs[key]) {
      nextFieldRevs[key] = curStamp;
    }
  }

  const winMeta = beats(incoming, current) ? incoming : current;
  const maxRev = Math.max(Number(current.rev) || 0, Number(incoming.rev) || 0);
  nextObj.id = current.id;
  nextObj.rev = maxRev;
  nextObj.cid = winMeta.cid;
  nextObj.fieldRevs = nextFieldRevs;

  return { merged: nextObj, changed };
}

export function computeRecordDiff<T extends VersionedRecord>(
  before: Record<string, T>,
  after: Record<string, T>,
  selfCid: string,
  minBaseRevById?: (id: string) => number
): { upserts: T[]; deletes: string[] } {
  const upserts: T[] = [];
  const deletes: string[] = [];

  for (const id of Object.keys(before)) {
    if (!(id in after)) deletes.push(id);
  }

  for (const id of Object.keys(after)) {
    const nextEl = after[id];
    const prevEl = before[id];
    if (!prevEl || JSON.stringify(prevEl) !== JSON.stringify(nextEl)) {
      const externalMin = minBaseRevById ? Number(minBaseRevById(id)) || 0 : 0;
      const nextRev = Math.max(Number(prevEl?.rev) || 0, Number(nextEl?.rev) || 0, externalMin) + 1;
      const nextFieldRevs: Record<string, FieldStamp> = { ...(prevEl?.fieldRevs ?? nextEl.fieldRevs ?? {}) };
      const prevFields = new Map<string, unknown>(prevEl ? Object.entries(prevEl) : []);
      const nextFields = new Map<string, unknown>(Object.entries(nextEl));
      const keys = new Set<string>([...prevFields.keys(), ...nextFields.keys()]);
      for (const k of keys) {
        if (META_FIELDS.has(k)) continue;
        if (!prevEl || JSON.stringify(prevFields.get(k)) !== JSON.stringify(nextFields.get(k))) {
          nextFieldRevs[k] = { rev: nextRev, cid: selfCid };
        }
      }
      upserts.push({
        ...nextEl,
        rev: nextRev,
        cid: selfCid,
        fieldRevs: nextFieldRevs,
      });
    }
  }

  return { upserts, deletes };
}
