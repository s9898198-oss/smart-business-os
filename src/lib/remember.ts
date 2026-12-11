/** 「記住我」：沒勾選時，登入 cookie 改成「關掉瀏覽器就失效」的暫時 cookie。 */
export const REMEMBER_COOKIE = "bos-remember";

type CookieOpts = { maxAge?: number; expires?: Date | number | string } & Record<string, unknown>;

export function applyRemember<T extends CookieOpts | undefined>(options: T, remember: boolean): T {
  if (remember || !options) return options;
  const rest = { ...options };
  delete rest.maxAge;
  delete rest.expires;
  return rest as T;
}
