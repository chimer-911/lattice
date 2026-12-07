import { handleCamProxy } from './_handlers.mjs';
export default async function handler(req, res) {
  return handleCamProxy(req, res);
}
