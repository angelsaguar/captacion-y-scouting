import { createClient } from '@supabase/supabase-js';
import type { RbacActorLike } from './permissions';
import { canDeleteRecords, isAdminUser } from './permissions';

const supabaseUrl = (import.meta as any).env?.VITE_SUPABASE_URL;
const supabaseAnonKey = (import.meta as any).env?.VITE_SUPABASE_ANON_KEY;

let localActorGetter: (() => RbacActorLike) | null = null;
let supabaseAccessTokenGetter: (() => Promise<string | null>) | null = null;

export function registerSupabaseAuthActorGetter(getter: () => RbacActorLike): void {
  localActorGetter = getter;
}

export function registerSupabaseAccessTokenGetter(getter: () => Promise<string | null>): void {
  supabaseAccessTokenGetter = getter;
}

export async function getRegisteredSupabaseAccessToken(): Promise<string | null> {
  if (!supabaseAccessTokenGetter) return null;
  try {
    return await supabaseAccessTokenGetter();
  } catch {
    return null;
  }
}

export const isUrlValid = (url: any) => {
  if (typeof url !== 'string' || !url) return false;
  return url.startsWith('http://') || url.startsWith('https://');
};

export const isSupabaseConfigured =
  isUrlValid(supabaseUrl) &&
  Boolean(supabaseAnonKey) &&
  !supabaseUrl?.includes('placeholder');

// Fail gracefully if environment variables are missing or invalid
if (!isSupabaseConfigured) {
  console.info(
    'Iniciando en modo de persistencia local segura (sin conexión directa a Supabase). ' +
    'Todos los datos se guardan y mantienen en el almacenamiento local del navegador.'
  );
}

// -------------------------------------------------------------
// Local Storage Persistent Supabase Fallback Client
// Prevents "Failed to fetch" errors and ensures complete functionality
// -------------------------------------------------------------
function createLocalStorageSupabaseClient(): any {
  const AUTH_KEY = 'ud_lapoveda_auth_session';
  const TABLE_PREFIX = 'ud_lapoveda_table_';
  const authListeners = new Set<(event: string, session: any) => void>();

  const getLocalSession = () => {
    try {
      const data = localStorage.getItem(AUTH_KEY);
      return data ? JSON.parse(data) : null;
    } catch {
      return null;
    }
  };

  const setLocalSession = (session: any) => {
    try {
      if (session) {
        localStorage.setItem(AUTH_KEY, JSON.stringify(session));
      } else {
        localStorage.removeItem(AUTH_KEY);
      }
    } catch (e) {
      console.warn('Error saving local session:', e);
    }
  };

  const getTableData = (table: string): any[] => {
    try {
      const data = localStorage.getItem(TABLE_PREFIX + table);
      return data ? JSON.parse(data) : [];
    } catch {
      return [];
    }
  };

  const setTableData = (table: string, data: any[]) => {
    try {
      localStorage.setItem(TABLE_PREFIX + table, JSON.stringify(data));
    } catch (e) {
      console.warn('Error saving table data for ' + table, e);
    }
  };

  const notifyAuthListeners = (event: string, session: any) => {
    authListeners.forEach((callback) => {
      try {
        callback(event, session);
      } catch (err) {
        console.error('Error in auth listener:', err);
      }
    });
  };

  class LocalQueryBuilder {
    private tableName: string;
    private selectColumns: string = '*';
    private filters: ((item: any) => boolean)[] = [];
    private sortFn: ((a: any, b: any) => number) | null = null;
    private limitCount: number | null = null;
    private rangeFrom: number | null = null;
    private rangeTo: number | null = null;
    private requestCount: string | null = null;
    private isSingle = false;
    private isMaybeSingle = false;
    private operation: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
    private returnRows = false;
    private mutationPayload: any = null;
    private upsertConflictField: string | null = null;

    constructor(tableName: string) {
      this.tableName = tableName;
    }

    select(columns?: string, options?: { count?: string }) {
      if (columns) {
        this.selectColumns = columns;
      }
      if (options?.count) {
        this.requestCount = options.count;
      }
      if (this.operation !== 'select') {
        this.returnRows = true;
      } else {
        this.operation = 'select';
      }
      return this;
    }

    insert(values: any | any[]) {
      this.operation = 'insert';
      this.mutationPayload = values;
      return this;
    }

    upsert(values: any | any[], options?: { onConflict?: string }) {
      this.operation = 'upsert';
      this.mutationPayload = values;
      this.upsertConflictField =
        options?.onConflict ||
        (this.tableName === 'player_attributes' ? 'player_id,atributo' : 'id');
      return this;
    }

    update(values: any) {
      this.operation = 'update';
      this.mutationPayload = values;
      return this;
    }

    delete() {
      this.operation = 'delete';
      return this;
    }

    eq(column: string, value: any) {
      this.filters.push((item) => String(item?.[column] ?? '') === String(value ?? ''));
      return this;
    }

    neq(column: string, value: any) {
      this.filters.push((item) => String(item?.[column] ?? '') !== String(value ?? ''));
      return this;
    }

    gt(column: string, value: any) {
      this.filters.push((item) => (item?.[column] ?? 0) > value);
      return this;
    }

    gte(column: string, value: any) {
      this.filters.push((item) => (item?.[column] ?? 0) >= value);
      return this;
    }

    lt(column: string, value: any) {
      this.filters.push((item) => (item?.[column] ?? 0) < value);
      return this;
    }

    lte(column: string, value: any) {
      this.filters.push((item) => (item?.[column] ?? 0) <= value);
      return this;
    }

    like(column: string, pattern: string) {
      const regex = new RegExp('^' + pattern.replace(/%/g, '.*') + '$', 'i');
      this.filters.push((item) => regex.test(String(item?.[column] ?? '')));
      return this;
    }

    ilike(column: string, pattern: string) {
      return this.like(column, pattern);
    }

    is(column: string, value: any) {
      this.filters.push((item) => item?.[column] === value);
      return this;
    }

    in(column: string, values: any[]) {
      const set = new Set((values || []).map((v) => String(v)));
      this.filters.push((item) => set.has(String(item?.[column] ?? '')));
      return this;
    }

    or(filtersStr: string) {
      if (!filtersStr) return this;
      const clauses = filtersStr.split(',').map((c) => c.trim()).filter(Boolean);
      this.filters.push((item) =>
        clauses.some((clause) => {
          const isNullMatch = clause.match(/^([^.]+)\.is\.null$/i);
          if (isNullMatch) {
            const col = isNullMatch[1];
            return item?.[col] === null || item?.[col] === undefined;
          }
          const eqMatch = clause.match(/^([^.]+)\.eq\.(.*)$/i);
          if (eqMatch) {
            const col = eqMatch[1];
            const rawVal = eqMatch[2].replace(/^["']|["']$/g, '');
            return String(item?.[col] ?? '') === rawVal;
          }
          return false;
        })
      );
      return this;
    }

    order(column: string, options?: { ascending?: boolean }) {
      const asc = options?.ascending !== false;
      this.sortFn = (a, b) => {
        const valA = a?.[column] ?? '';
        const valB = b?.[column] ?? '';
        if (valA < valB) return asc ? -1 : 1;
        if (valA > valB) return asc ? 1 : -1;
        return 0;
      };
      return this;
    }

    limit(count: number) {
      this.limitCount = count;
      return this;
    }

    range(from: number, to: number) {
      this.rangeFrom = from;
      this.rangeTo = to;
      return this;
    }

    single() {
      this.isSingle = true;
      return this;
    }

    maybeSingle() {
      this.isMaybeSingle = true;
      return this;
    }

    private execute(): { data: any; error: any; count?: number } {
      const currentActor = localActorGetter ? localActorGetter() : undefined;
      if (currentActor) {
        if (currentActor.active === false) {
          return {
            data: null,
            error: {
              message: 'Tu cuenta ha sido desactivada por el administrador.',
              code: '42501',
            },
          };
        }
        if (this.operation === 'delete' && !canDeleteRecords(currentActor)) {
          return {
            data: null,
            error: {
              message: 'Permiso denegado (403): solo el Administrador Principal puede eliminar registros.',
              code: '42501',
            },
          };
        }
        if (this.tableName === 'users' && this.operation !== 'select' && !isAdminUser(currentActor)) {
          return {
            data: null,
            error: {
              message: 'Permiso denegado (403): solo el Administrador Principal puede modificar usuarios o roles.',
              code: '42501',
            },
          };
        }
      }

      let currentTable = getTableData(this.tableName);

      if (this.operation === 'insert') {
        const rowsToAdd = Array.isArray(this.mutationPayload)
          ? this.mutationPayload
          : [this.mutationPayload];
        const stamped = rowsToAdd.map((r) => ({
          id:
            r.id ||
            (this.tableName === 'player_attributes' && r.player_id && r.atributo
              ? `attr_${r.player_id}_${r.atributo}`
              : typeof crypto !== 'undefined' && crypto.randomUUID
                ? crypto.randomUUID()
                : 'rec_' + Math.random().toString(36).substr(2, 9)),
          created_at: r.created_at || new Date().toISOString(),
          ...r,
        }));
        currentTable = [...currentTable, ...stamped];
        setTableData(this.tableName, currentTable);
        if (this.isSingle) return { data: stamped[0] ?? null, error: null };
        if (this.isMaybeSingle) return { data: stamped[0] ?? null, error: null };
        if (this.returnRows || Array.isArray(this.mutationPayload)) return { data: stamped, error: null };
        return { data: stamped[0], error: null };
      }

      if (this.operation === 'upsert') {
        const rowsToUpsert = Array.isArray(this.mutationPayload)
          ? this.mutationPayload
          : [this.mutationPayload];

        const conflictKeys = (
          this.upsertConflictField ||
          (this.tableName === 'player_attributes' ? 'player_id,atributo' : 'id')
        )
          .split(',')
          .map((k) => k.trim());

        const nextTable = [...currentTable];
        const savedRows: any[] = [];
        for (const row of rowsToUpsert) {
          const matchIndex = nextTable.findIndex((existing) => {
            if (this.tableName === 'player_attributes' && row.player_id !== undefined && row.atributo !== undefined) {
              return (
                String(existing.player_id ?? '') === String(row.player_id ?? '') &&
                String(existing.atributo ?? '') === String(row.atributo ?? '')
              );
            }
            return conflictKeys.every(
              (k) =>
                row[k] !== undefined &&
                existing[k] !== undefined &&
                String(existing[k]) === String(row[k])
            );
          });

          const deterministicId =
            this.tableName === 'player_attributes' && row.player_id && row.atributo
              ? `attr_${row.player_id}_${row.atributo}`
              : undefined;

          const entry = {
            id:
              row.id ||
              (matchIndex >= 0
                ? nextTable[matchIndex].id || deterministicId
                : deterministicId ||
                  (typeof crypto !== 'undefined' && crypto.randomUUID
                    ? crypto.randomUUID()
                    : 'rec_' + Math.random().toString(36).substr(2, 9))),
            created_at:
              matchIndex >= 0
                ? nextTable[matchIndex].created_at
                : row.created_at || new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...row,
          };

          if (matchIndex >= 0) {
            nextTable[matchIndex] = { ...nextTable[matchIndex], ...entry };
            savedRows.push(nextTable[matchIndex]);
          } else {
            nextTable.push(entry);
            savedRows.push(entry);
          }
        }
        setTableData(this.tableName, nextTable);
        if (this.isSingle || this.isMaybeSingle) return { data: savedRows[0] ?? null, error: null };
        if (this.returnRows || Array.isArray(this.mutationPayload)) return { data: savedRows, error: null };
        return { data: this.mutationPayload, error: null };
      }

      if (this.operation === 'update') {
        const updatedRows: any[] = [];
        const nextTable = currentTable.map((item) => {
          const matches = this.filters.every((f) => f(item));
          if (matches) {
            const nextItem = {
              ...item,
              ...this.mutationPayload,
              updated_at: new Date().toISOString(),
            };
            updatedRows.push(nextItem);
            return nextItem;
          }
          return item;
        });
        setTableData(this.tableName, nextTable);
        if (this.isSingle || this.isMaybeSingle) return { data: updatedRows[0] ?? null, error: null };
        if (this.returnRows) return { data: updatedRows, error: null };
        return { data: this.mutationPayload, error: null };
      }

      if (this.operation === 'delete') {
        const nextTable = currentTable.filter((item) => !this.filters.every((f) => f(item)));
        setTableData(this.tableName, nextTable);
        return { data: null, error: null };
      }

      // SELECT OPERATION
      let results = currentTable.filter((item) => this.filters.every((f) => f(item)));

      // Relational join for players -> player_attributes when requested in select()
      if (this.tableName === 'players' && this.selectColumns.includes('player_attributes')) {
        const allAttrs = getTableData('player_attributes');
        results = results.map((player) => {
          const tableAttrs = allAttrs.filter(
            (a) => String(a?.player_id ?? '') === String(player?.id ?? '')
          );
          const embeddedAttrs = Array.isArray(player?.attributes) ? player.attributes : [];
          const mergedMap = new Map<string, any>();
          embeddedAttrs.forEach((a: any) => {
            if (a && a.atributo) {
              mergedMap.set(a.atributo, {
                ...a,
                player_id: a.player_id || player.id,
                valor: typeof a.valor === 'number' ? a.valor : Number(a.valor) || 0,
              });
            }
          });
          tableAttrs.forEach((a: any) => {
            if (a && a.atributo && !String(a.atributo).includes(':')) {
              mergedMap.set(a.atributo, {
                ...a,
                player_id: a.player_id || player.id,
                valor: typeof a.valor === 'number' ? a.valor : Number(a.valor) || 0,
              });
            }
          });
          return {
            ...player,
            attributes: Array.from(mergedMap.values()),
          };
        });
      }

      if (this.sortFn) {
        results.sort(this.sortFn);
      }

      const totalCount = results.length;

      if (this.rangeFrom !== null && this.rangeTo !== null && this.rangeFrom >= 0 && this.rangeTo >= this.rangeFrom) {
        results = results.slice(this.rangeFrom, this.rangeTo + 1);
      }

      if (this.limitCount !== null && this.limitCount >= 0) {
        results = results.slice(0, this.limitCount);
      }

      if (this.isSingle) {
        if (results.length === 0) {
          return { data: null, error: { message: 'Row not found', code: 'PGRST116' } };
        }
        return { data: results[0], error: null };
      }

      if (this.isMaybeSingle) {
        return { data: results.length > 0 ? results[0] : null, error: null };
      }

      return {
        data: results,
        error: null,
        ...(this.requestCount ? { count: totalCount } : {}),
      };
    }

    then(onfulfilled?: (value: any) => any, onrejected?: (reason: any) => any) {
      try {
        const res = this.execute();
        return Promise.resolve(res).then(onfulfilled, onrejected);
      } catch (err) {
        return Promise.reject(err).then(onfulfilled, onrejected);
      }
    }
  }

  return {
    auth: {
      async getSession() {
        const session = getLocalSession();
        return { data: { session }, error: null };
      },
      async getUser() {
        const session = getLocalSession();
        return { data: { user: session?.user || null }, error: null };
      },
      async signInWithPassword(_credentials: { email: string; password?: string }) {
        return {
          data: { user: null, session: null },
          error: {
            message:
              'El inicio de sesión con contraseña local ha sido deshabilitado por seguridad. Utiliza exclusivamente el acceso con cuenta Google verificada (Firebase Authentication).',
          },
        };
      },
      async signUp(_payload: any) {
        return {
          data: { user: null, session: null },
          error: {
            message:
              'El registro libre con clave estática ha sido deshabilitado. Solo cuentas Google expresamente autorizadas pueden acceder mediante Firebase Authentication.',
          },
        };
      },
      async signOut() {
        setLocalSession(null);
        notifyAuthListeners('SIGNED_OUT', null);
        return { error: null };
      },
      onAuthStateChange(callback: (event: string, session: any) => void) {
        authListeners.add(callback);
        // Dispatch current state synchronously next tick
        setTimeout(() => {
          callback('INITIAL_SESSION', getLocalSession());
        }, 0);
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                authListeners.delete(callback);
              },
            },
          },
        };
      },
    },

    from(tableName: string) {
      return new LocalQueryBuilder(tableName);
    },

    storage: {
      from(bucketName: string) {
        return {
          async upload(path: string, file: any, options?: any) {
            return { data: { path }, error: null };
          },
          getPublicUrl(path: string) {
            return {
              data: {
                publicUrl: path.startsWith('http') || path.startsWith('data:') ? path : path,
              },
            };
          },
          async remove(paths: string[]) {
            return { data: paths, error: null };
          },
        };
      },
    },
  };
}

export const supabase: any = isSupabaseConfigured
  ? createClient(supabaseUrl!, supabaseAnonKey!, {
      accessToken: async () => await getRegisteredSupabaseAccessToken(),
    })
  : createLocalStorageSupabaseClient();
