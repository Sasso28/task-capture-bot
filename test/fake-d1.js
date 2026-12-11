// Minimal in-memory stand-in for the D1 statements the topic code uses. Matches on SQL text.
export function makeEnv(seed = {}) {
  const store = {
    topic_parts: [...(seed.topic_parts || [])],
    topic_locks: new Map(),
    folders: new Map(Object.entries(seed.folders || {})),
    item_locations: new Map(),
    items: (seed.items || []).map((r) => ({ status: 'open', done_at: null, ...r })),
  };

  function query(sql, args) {
    if (/FROM topic_parts WHERE category = \?/.test(sql)) return store.topic_parts.filter((r) => r.category === args[0]);
    if (/FROM topic_parts WHERE part = 1/.test(sql)) return store.topic_parts.filter((r) => r.part === 1);
    if (/FROM folders WHERE category = \?/.test(sql)) {
      const id = store.folders.get(args[0]);
      return id ? [{ folder_id: id }] : [];
    }
    if (/FROM item_locations WHERE item_id = \?/.test(sql)) {
      const loc = store.item_locations.get(args[0]);
      return loc ? [loc] : [];
    }
    if (/FROM items WHERE goal_id = \?/.test(sql)) return store.items.filter((r) => r.goal_id === args[0]).map((r) => ({ ...r }));
    if (/FROM items WHERE category = 'Goals'/.test(sql)) return store.items.filter((r) => r.category === 'Goals' && r.status !== 'done').map((r) => ({ ...r }));
    if (/FROM items WHERE id = \?/.test(sql)) return store.items.filter((r) => r.id === args[0]).map((r) => ({ ...r }));
    if (/FROM items LEFT JOIN item_locations/.test(sql)) {
      return store.items.map((r) => {
        const loc = store.item_locations.get(r.id);
        const part = loc && store.topic_parts.find((p) => p.category === loc.category && p.topic_key === loc.topic_key && p.part === 1);
        return { ...r, topic: part ? part.display_name : null };
      });
    }
    return [];
  }

  function exec(sql, args) {
    if (/DELETE FROM topic_locks WHERE topic_id = \? AND expires_at < \?/.test(sql)) {
      for (const [k, v] of store.topic_locks) if (k === args[0] && v < args[1]) store.topic_locks.delete(k);
      return { meta: { changes: 0 } };
    }
    if (/INSERT OR IGNORE INTO topic_locks/.test(sql)) {
      if (store.topic_locks.has(args[0])) return { meta: { changes: 0 } };
      store.topic_locks.set(args[0], args[1]);
      return { meta: { changes: 1 } };
    }
    if (/DELETE FROM topic_locks WHERE topic_id = \? AND expires_at = \?/.test(sql)) {
      if (store.topic_locks.get(args[0]) === args[1]) store.topic_locks.delete(args[0]);
      return { meta: { changes: 1 } };
    }
    if (/INSERT INTO folders/.test(sql)) {
      store.folders.set(args[0], args[1]);
      return { meta: { changes: 1 } };
    }
    if (/INSERT OR REPLACE INTO topic_parts/.test(sql)) {
      const [category, topic_key, part, display_name, drive_file_id, item_count, size_bytes] = args;
      store.topic_parts = store.topic_parts.filter((r) => !(r.category === category && r.topic_key === topic_key && r.part === part));
      store.topic_parts.push({ category, topic_key, part, display_name, drive_file_id, item_count, size_bytes });
      return { meta: { changes: 1 } };
    }
    if (/INSERT OR REPLACE INTO item_locations/.test(sql)) {
      const [item_id, category, topic_key, part] = args;
      store.item_locations.set(item_id, { item_id, category, topic_key, part });
      return { meta: { changes: 1 } };
    }
    if (/DELETE FROM topic_parts WHERE category = \? AND topic_key = \? AND part = \?/.test(sql)) {
      const [category, topic_key, part] = args;
      store.topic_parts = store.topic_parts.filter((r) => !(r.category === category && r.topic_key === topic_key && r.part === part));
      return { meta: { changes: 1 } };
    }
    if (/DELETE FROM item_locations WHERE item_id = \?/.test(sql)) {
      store.item_locations.delete(args[0]);
      return { meta: { changes: 1 } };
    }
    if (/UPDATE items SET status = \?, done_at = \?, event_id = \? WHERE id = \?/.test(sql)) {
      const [status, done_at, event_id, id] = args;
      const row = store.items.find((r) => r.id === id);
      if (row) Object.assign(row, { status, done_at, event_id });
      return { meta: { changes: row ? 1 : 0 } };
    }
    if (/UPDATE items SET goal_id = \?, data = \? WHERE id = \?/.test(sql)) {
      const [goal_id, data, id] = args;
      const row = store.items.find((r) => r.id === id);
      if (row) Object.assign(row, { goal_id, data });
      return { meta: { changes: row ? 1 : 0 } };
    }
    if (/UPDATE items SET data = \? WHERE id = \?/.test(sql)) {
      const [data, id] = args;
      const row = store.items.find((r) => r.id === id);
      if (row) row.data = data;
      return { meta: { changes: row ? 1 : 0 } };
    }
    return { meta: { changes: 0 } };
  }

  const db = {
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...a) {
          args = a;
          return stmt;
        },
        async all() {
          return { results: query(sql, args) };
        },
        async first() {
          return query(sql, args)[0] ?? null;
        },
        async run() {
          return exec(sql, args);
        },
      };
      return stmt;
    },
  };
  return { store, 'task-capture-binding': db };
}
