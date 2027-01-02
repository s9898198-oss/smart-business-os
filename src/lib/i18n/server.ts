import "server-only";
import { cookies } from "next/headers";
import { LANG_COOKIE, toLang, translator, type Lang, type T } from "./index";

/** 伺服器畫面用：讀這台裝置選的語言 */
export async function getLang(): Promise<Lang> {
  return toLang((await cookies()).get(LANG_COOKIE)?.value);
}
export async function getT(): Promise<T> {
  return translator(await getLang());
}
