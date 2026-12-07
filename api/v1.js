import { handleV1Api } from './_handlers.mjs';
export default async function handler(req, res) {
  return handleV1Api(req, res);
}
