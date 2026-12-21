import mongoose from 'mongoose';
import { edition, snapshotKey } from './journey2026.js';

// Use only the dedicated snapshot reader. No application DB fallback or index creation.
export function journeyReader(uri) {
  if (!uri) return null;
  let url;
  try { url = new URL(uri); } catch { return null; }
  if (url.protocol !== 'mongodb+srv:' || url.pathname !== '/ffn_wrap_review' ||
      url.username !== 'ffn_wrap_review_reader' || !url.password || url.hash ||
      [...url.searchParams.keys()].some(k => !['appName', 'authSource'].includes(k))) return null;
  let connection;
  async function connect() {
    const client = new mongoose.mongo.MongoClient(uri, { maxPoolSize: 2, serverSelectionTimeoutMS: 3000 });
    try {
      await client.connect();
      return client.db('ffn_wrap_review').collection('journey2026snapshots');
    } catch {
      connection = undefined;
      await client.close();
      throw Error('Journey storage unavailable');
    }
  }
  return async wallet => {
    const key = snapshotKey(wallet);
    connection ??= connect();
    return (await connection).findOne({
      _id: key, wallet, chainId: 137, editionId: edition.id, status: 'reviewed',
    }, { maxTimeMS: 2000 });
  };
}
