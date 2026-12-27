import type {
  MoodleCourse,
  MoodleCourseFile,
  MoodleCourseModule,
  MoodleCourseSection,
  MoodleSiteInfo,
} from "../types"

/**
 * Moodle Web Services (legacy `wstoken` / `/webservice/rest/server.php`)
 * client — Phase D.1 proof-of-concept only (see
 * reports/אינטגרציית Moodle - מחקר ותכנון.md, section ג.1 for the research
 * this implements against: core_webservice_get_site_info,
 * core_enrol_get_users_courses, core_course_get_contents).
 *
 * Deliberately minimal: no retry/backoff, no rate limiting, no OAuth2/
 * extension variants — those belong to the real LmsConnector (Phase D.2+),
 * not this throwaway-script-scoped client. `downloadFile` is the one piece
 * that MUST stay server-side forever (not just in the POC): the file token
 * travels as a URL query parameter, which is a documented Moodle leak risk
 * (MDL-66376) if ever done from a browser instead of our own backend.
 */

export class MoodleApiError extends Error {
  constructor(
    message: string,
    public readonly errorCode?: string
  ) {
    super(message)
    this.name = "MoodleApiError"
  }
}

function buildParams(wsfunction: string, token: string, params: Record<string, unknown>): URLSearchParams {
  const body = new URLSearchParams()
  body.set("wstoken", token)
  body.set("wsfunction", wsfunction)
  body.set("moodlewsrestformat", "json")
  flattenParams(params, "", body)
  return body
}

// Moodle's REST bridge expects PHP-array-style keys for nested params, e.g.
// options[0][name]=x&options[0][value]=y — flatten arrays/objects accordingly.
function flattenParams(value: unknown, prefix: string, out: URLSearchParams): void {
  if (value === undefined || value === null) return
  if (Array.isArray(value)) {
    value.forEach((item, i) => flattenParams(item, `${prefix}[${i}]`, out))
  } else if (typeof value === "object") {
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      flattenParams(v, prefix ? `${prefix}[${key}]` : key, out)
    }
  } else {
    out.set(prefix, String(value))
  }
}

async function callMoodleFunction<T>(
  baseUrl: string,
  token: string,
  wsfunction: string,
  params: Record<string, unknown> = {}
): Promise<T> {
  const url = `${baseUrl.replace(/\/+$/, "")}/webservice/rest/server.php`
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: buildParams(wsfunction, token, params),
  })
  if (!res.ok) {
    throw new MoodleApiError(`Moodle REST call to ${wsfunction} failed with HTTP ${res.status}`)
  }
  const json = await res.json()
  // Moodle signals errors with HTTP 200 + an {exception, errorcode, message}
  // body, not an HTTP error status — must check the shape explicitly.
  if (json && typeof json === "object" && "exception" in json) {
    throw new MoodleApiError(String(json.message ?? json.exception), String(json.errorcode ?? ""))
  }
  return json as T
}

export async function getSiteInfo(baseUrl: string, token: string): Promise<MoodleSiteInfo> {
  const raw = await callMoodleFunction<{
    sitename: string
    userid: number
    username: string
    fullname: string
    functions: { name: string }[]
  }>(baseUrl, token, "core_webservice_get_site_info")
  return {
    siteName: raw.sitename,
    userId: raw.userid,
    username: raw.username,
    fullName: raw.fullname,
    functions: (raw.functions ?? []).map((f) => f.name),
  }
}

export async function getUserCourses(baseUrl: string, token: string, moodleUserId: number): Promise<MoodleCourse[]> {
  const raw = await callMoodleFunction<
    { id: number; shortname: string; fullname: string; summary: string }[]
  >(baseUrl, token, "core_enrol_get_users_courses", { userid: moodleUserId })
  return raw.map((c) => ({ id: c.id, shortName: c.shortname, fullName: c.fullname, summary: c.summary }))
}

export async function getCourseContents(baseUrl: string, token: string, courseId: number): Promise<MoodleCourseSection[]> {
  const raw = await callMoodleFunction<
    {
      name: string
      modules: {
        name: string
        modname: string
        contents?: { filename: string; fileurl: string; mimetype: string | null; filesize: number | null; timemodified: number | null }[]
      }[]
    }[]
  >(baseUrl, token, "core_course_get_contents", { courseid: courseId })

  return raw.map((section) => ({
    name: section.name,
    modules: section.modules.map(
      (mod): MoodleCourseModule => ({
        name: mod.name,
        modName: mod.modname,
        files: (mod.contents ?? [])
          .filter((f) => f.fileurl)
          .map(
            (f): MoodleCourseFile => ({
              fileName: f.filename,
              fileUrl: f.fileurl,
              mimeType: f.mimetype,
              fileSize: f.filesize,
              timeModified: f.timemodified,
            })
          ),
      })
    ),
  }))
}

/**
 * Downloads a course file's bytes. SERVER-SIDE ONLY — never call this from
 * client code. Moodle's file URLs require the token appended as a query
 * parameter (there is no Authorization-header alternative for
 * pluginfile.php), so doing this from a browser would leak the token into
 * network logs/browser history (see the report's security section, ח').
 */
export async function downloadFile(fileUrl: string, token: string): Promise<{ bytes: Uint8Array; contentType: string }> {
  const url = new URL(fileUrl)
  url.searchParams.set("token", token)
  const res = await fetch(url.toString())
  if (!res.ok) {
    throw new MoodleApiError(`Moodle file download failed with HTTP ${res.status} for ${fileUrl}`)
  }
  const buf = await res.arrayBuffer()
  return { bytes: new Uint8Array(buf), contentType: res.headers.get("content-type") ?? "application/octet-stream" }
}
