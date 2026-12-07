import { handleIntelProxy } from './_handlers.mjs';
export default async function handler(req, res) {
  return handleIntelProxy(req, res);
}
