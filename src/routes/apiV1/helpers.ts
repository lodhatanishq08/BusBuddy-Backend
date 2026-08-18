import type { NextFunction, Request, RequestHandler, Response } from 'express';

export function asyncHandler(handler: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler {
  return (req, res, next) => {
    void handler(req, res, next).catch(next);
  };
}

export function dataResponse<T>(data: T) {
  return { data };
}

export function pathParam(params: Record<string, string | string[]>, name: string): string {
  const value = params[name];
  return Array.isArray(value) ? value[0] : value;
}
