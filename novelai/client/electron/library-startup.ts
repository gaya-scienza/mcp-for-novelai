import path from 'node:path';
import { openLibraryRepository } from './library/repository';
import { buildHistoryTagIndex } from './library/history-tag-index';
import { activateLibrary } from './library-runtime';
import { recoverLibraryFileOperations } from './library-file-operations';

/**
 * The first writable open creates a fresh v9 library or upgrades v8 in one transaction, before the read-only index
 * worker starts. An interrupted upgrade rolls back; an unsupported library is refused unchanged (repository.ts).
 */
export async function initializeAssetLibrary(options: { userDataRoot: string; libraryDirectory: string; useWorker?: boolean }) {
  const databasePath = path.join(options.userDataRoot, 'library.sqlite');
  // Created (or checked) before the history tag worker opens it read-only; the main connection opens after the worker.
  openLibraryRepository({ filePath: databasePath, userDataRoot: options.userDataRoot, libraryDirectory: options.libraryDirectory }).close();
  await buildHistoryTagIndex({ databasePath, libraryDirectory: options.libraryDirectory, userDataRoot: options.userDataRoot, useWorker: options.useWorker ?? true });
  const repository = openLibraryRepository({ filePath: databasePath, userDataRoot: options.userDataRoot, libraryDirectory: options.libraryDirectory });
  activateLibrary(repository, options);
  await recoverLibraryFileOperations(repository);
  return repository;
}
