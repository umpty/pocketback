import bytes from 'virtual:sqlite-wasm';
import init from '@sqlite.org/sqlite-wasm';
import type { Sqlite3Static } from './sql.ts';

type Imports = WebAssembly.Imports;
type Receive = (instance: WebAssembly.Instance, module: WebAssembly.Module) => void;

const initialize: (options: object) => Promise<Sqlite3Static> = init;

/** Starts SQLite from the program that is part of the page. It is never fetched, because the page may not connect. */
export function loadSqlite(): Promise<Sqlite3Static> {
  return initialize({
    instantiateWasm(imports: Imports, receive: Receive) {
      WebAssembly.instantiate(bytes, imports).then(({ instance, module }) =>
        receive(instance, module),
      );
      return {};
    },
  });
}
