import { authConfig } from "./auth";
import { apiJson } from "./http";
import type {
  HomeworkAssignment,
  HomeworkAssignmentDetail,
  HomeworkAssignmentInput,
  HomeworkAttemptSession,
  HomeworkAttemptSignalResult,
  HomeworkReviewAction,
  HomeworkReviewQueueItem,
  HomeworkStudentProgress,
  HomeworkStudentProgressDetail,
  HomeworkSubmission,
  LessonHomeworkInput,
  LessonMaterialSubmissionInput,
  StudentHomeworkDetail,
  StudentVocabularyHomeworkDetail,
  TeacherHomeworkSubmissionDetail,
  VocabularyHomeworkInput,
} from "./types";

export async function fetchHomeworkAssignments(config = authConfig): Promise<HomeworkAssignment[]> {
  return apiJson<HomeworkAssignment[]>("/api/assignments", { method: "GET" }, config);
}

export async function fetchHomeworkAssignment(
  assignmentId: string,
  config = authConfig,
): Promise<HomeworkAssignmentDetail> {
  return apiJson<HomeworkAssignmentDetail>(`/api/assignments/${assignmentId}`, { method: "GET" }, config);
}

export async function fetchHomeworkSubmissionResult(
  assignmentId: string,
  submissionId: string,
  config = authConfig,
): Promise<TeacherHomeworkSubmissionDetail> {
  return apiJson<TeacherHomeworkSubmissionDetail>(
    `/api/assignments/${assignmentId}/submissions/${submissionId}`,
    { method: "GET" },
    config,
  );
}

export async function createHomeworkAssignment(
  input: HomeworkAssignmentInput,
  config = authConfig,
): Promise<HomeworkAssignmentDetail> {
  return apiJson<HomeworkAssignmentDetail>(
    "/api/assignments",
    {
      method: "POST",
      body: JSON.stringify(input),
    },
    config,
    201,
  );
}

export async function createHomeworkFromScheduledLesson(
  lessonId: string,
  input: LessonHomeworkInput = {},
  config = authConfig,
): Promise<HomeworkAssignmentDetail> {
  return apiJson<HomeworkAssignmentDetail>(
    `/api/schedule/lessons/${lessonId}/homework`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
    config,
    201,
  );
}

export async function createVocabularyHomeworkAssignment(
  input: VocabularyHomeworkInput,
  config = authConfig,
): Promise<HomeworkAssignmentDetail> {
  return apiJson<HomeworkAssignmentDetail>(
    "/api/assignments/vocabulary",
    { method: "POST", body: JSON.stringify(input) },
    config,
    201,
  );
}

export async function reviewVocabularyHomeworkAssignment(
  assignmentId: string,
  studentSubject: string,
  action: "ACCEPT" | "RETURN",
  note?: string | null,
  config = authConfig,
): Promise<HomeworkAssignmentDetail> {
  return apiJson<HomeworkAssignmentDetail>(
    `/api/assignments/${assignmentId}/vocabulary-review/${encodeURIComponent(studentSubject)}`,
    { method: "PATCH", body: JSON.stringify({ action, note: note?.trim() || null }) },
    config,
  );
}

export async function fetchMyHomeworkAssignments(config = authConfig): Promise<HomeworkAssignment[]> {
  return apiJson<HomeworkAssignment[]>("/api/me/assignments", { method: "GET" }, config);
}

export async function fetchMyHomeworkAssignment(
  assignmentId: string,
  config = authConfig,
): Promise<StudentHomeworkDetail> {
  return apiJson<StudentHomeworkDetail>(`/api/me/assignments/${assignmentId}`, { method: "GET" }, config);
}

export async function fetchMyVocabularyHomeworkAssignment(
  assignmentId: string,
  config = authConfig,
): Promise<StudentVocabularyHomeworkDetail> {
  return apiJson<StudentVocabularyHomeworkDetail>(
    `/api/me/assignments/${assignmentId}/vocabulary`,
    { method: "GET" },
    config,
  );
}

export async function saveMyHomeworkAssignmentSubmission(
  assignmentId: string,
  input: LessonMaterialSubmissionInput,
  config = authConfig,
): Promise<HomeworkSubmission> {
  return apiJson<HomeworkSubmission>(
    `/api/me/assignments/${assignmentId}/submission`,
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
    config,
  );
}

export async function openMyHomeworkAttempt(assignmentId: string, config = authConfig): Promise<HomeworkAttemptSession> {
  return apiJson<HomeworkAttemptSession>(`/api/me/assignments/${assignmentId}/attempt-sessions`, { method: "POST" }, config);
}

export async function signalMyHomeworkAttempt(
  assignmentId: string,
  sessionId: string,
  input: { actions: number; gameBlockId?: string | null },
  config = authConfig,
  keepalive = false,
): Promise<HomeworkAttemptSignalResult> {
  return apiJson<HomeworkAttemptSignalResult>(
    `/api/me/assignments/${assignmentId}/attempt-sessions/${sessionId}/signals`,
    { method: "POST", body: JSON.stringify(input), keepalive },
    config,
  );
}

export async function reviewHomeworkAssignment(
  assignmentId: string,
  studentSubject: string,
  action: HomeworkReviewAction,
  note?: string | null,
  config = authConfig,
): Promise<HomeworkAssignmentDetail> {
  return apiJson<HomeworkAssignmentDetail>(
    `/api/assignments/${assignmentId}/review/${encodeURIComponent(studentSubject)}`,
    { method: "PATCH", body: JSON.stringify({ action, note: note?.trim() || null }) },
    config,
  );
}

export async function fetchHomeworkReviewQueue(config = authConfig): Promise<HomeworkReviewQueueItem[]> {
  return apiJson<HomeworkReviewQueueItem[]>("/api/assignments/review-queue", { method: "GET" }, config);
}

export async function fetchHomeworkReviewCount(config = authConfig): Promise<number> {
  return (await apiJson<{ count: number }>("/api/assignments/review-queue/count", { method: "GET" }, config)).count;
}

export async function fetchHomeworkStudentProgress(config = authConfig): Promise<HomeworkStudentProgress[]> {
  return apiJson<HomeworkStudentProgress[]>("/api/assignments/progress/students", { method: "GET" }, config);
}

export async function fetchHomeworkStudentProgressDetail(
  studentSubject: string,
  config = authConfig,
): Promise<HomeworkStudentProgressDetail> {
  return apiJson<HomeworkStudentProgressDetail>(
    `/api/assignments/progress/students/${encodeURIComponent(studentSubject)}`,
    { method: "GET" },
    config,
  );
}
