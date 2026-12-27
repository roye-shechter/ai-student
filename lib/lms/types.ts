/**
 * Minimal types for the Moodle Web Services connector used by the Phase D.1
 * proof-of-concept (scripts/test-moodle-poc.mjs). This is a narrow subset of
 * the fuller LmsConnector interface sketched in
 * reports/אינטגרציית Moodle - מחקר ותכנון.md — just enough to list a
 * student's courses, read one course's contents, and download one file.
 * Multi-provider abstraction (Canvas, Google Classroom, ...) and the
 * authenticate()/syncChanges()/revokeConnection() lifecycle from that design
 * are deliberately out of scope here until Phase D.2 actually needs them.
 */

export type MoodleSiteInfo = {
  siteName: string
  userId: number
  username: string
  fullName: string
  functions: string[]
}

export type MoodleCourse = {
  id: number
  shortName: string
  fullName: string
  summary: string
}

export type MoodleCourseFile = {
  fileName: string
  fileUrl: string
  mimeType: string | null
  fileSize: number | null
  timeModified: number | null
}

export type MoodleCourseModule = {
  name: string
  modName: string // "resource" | "folder" | "assign" | ...
  files: MoodleCourseFile[]
}

export type MoodleCourseSection = {
  name: string
  modules: MoodleCourseModule[]
}
