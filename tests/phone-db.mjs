// An in-memory stand-in for a Convex database, enough for the phone
// handlers: get, insert, patch, delete, and queries by index equality.
// Shared by the phone tests (mate-phone, mate-phone-payments) and the
// channel tests (mate-directory, mate-policy), which also use index ranges
// and normalizeId.

export class Db {
  constructor(rows) {
    this.rows = rows;
    this.next = 0;
  }
  table(name) {
    return (this.rows[name] ??= []);
  }
  // An id is one of the table's when it is shaped like the ids insert
  // makes, or a row there has it (fixtures may name rows any way they like).
  normalizeId(table, id) {
    if (typeof id !== "string") return null;
    return id.startsWith(`${table}:`) || this.table(table).some((row) => row._id === id) ? id : null;
  }
  async get(id) {
    return Object.values(this.rows).flat().find((row) => row._id === id) ?? null;
  }
  async insert(table, row) {
    const id = `${table}:${++this.next}`;
    this.table(table).push({ _id: id, _creationTime: Date.now(), ...row });
    return id;
  }
  async patch(id, fields) {
    const row = await this.get(id);
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) delete row[key];
      else row[key] = value;
    }
  }
  async delete(id) {
    for (const rows of Object.values(this.rows)) {
      const i = rows.findIndex((row) => row._id === id);
      if (i >= 0) rows.splice(i, 1);
    }
  }
  query(table) {
    const filters = [];
    const ranges = [];
    let desc = false;
    const compare = { gt: (a, b) => a > b, gte: (a, b) => a >= b, lt: (a, b) => a < b, lte: (a, b) => a <= b };
    const result = () => {
      const rows = this.table(table).filter(
        (row) =>
          filters.every(([field, value]) => row[field] === value) &&
          ranges.every(([field, op, value]) => compare[op](row[field], value)),
      );
      return desc ? [...rows].reverse() : rows;
    };
    const terminal = {
      first: async () => result()[0] ?? null,
      unique: async () => result()[0] ?? null,
      collect: async () => result(),
      take: async (n) => result().slice(0, n),
      order: (direction) => ((desc = direction === "desc"), terminal),
    };
    return {
      ...terminal,
      withIndex: (_name, build) => {
        const q = { eq: (field, value) => (filters.push([field, value]), q) };
        for (const op of Object.keys(compare)) q[op] = (field, value) => (ranges.push([field, op, value]), q);
        build?.(q);
        return terminal;
      },
    };
  }
}
