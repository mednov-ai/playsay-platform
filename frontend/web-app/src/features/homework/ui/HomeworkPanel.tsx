import { isLessonMaterial } from "../../materials/model/materialCategory";
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { ArrowLeft, BookOpenCheck, Loader2, RefreshCw } from "lucide-react";
import { Button } from "../../../components/ui/button";
import {
  createHomeworkAssignment,
  createHomeworkFromScheduledLesson,
  createVocabularyHomeworkAssignment,
  type AdminUserProfile,
  type LessonMaterial,
  type MeProfile,
  type ScheduledLesson,
  type VocabularyPracticeMode,
  type VocabularyPracticePreview,
  type VocabularyPracticeSettings,
} from "../../../shared/api/playsay";
import { useAppTranslation } from "../../../shared/i18n";
import { useHomeworkAssignments } from "../hooks/useHomeworkAssignments";
import { useHomeworkAttemptSignals } from "../hooks/useHomeworkAttemptSignals";
import { useHomeworkReviewCount } from "../hooks/useHomeworkReviewCount";
import { homeworkLooksEmpty, homeworkMaterialTraits } from "../model/homeworkEffort";
import { localDateTimeToIso, studentSearchText } from "../model/homeworkUtils";
import { HomeworkAssignmentList } from "./HomeworkAssignmentList";
import { HomeworkCreateForm } from "./HomeworkCreateForm";
import { HomeworkEmptySubmitDialog } from "./HomeworkEmptySubmitDialog";
import { HomeworkProgressSection } from "./HomeworkProgressSection";
import { HomeworkReviewQueue } from "./HomeworkReviewQueue";
import { StudentHomeworkDetailView } from "./StudentHomeworkDetailView";
import { StudentVocabularyHomeworkView } from "./StudentVocabularyHomeworkView";
import { TeacherHomeworkDetail } from "./TeacherHomeworkDetail";
import { PersonalPracticeComposer } from "../../vocabulary/ui/PersonalPracticeComposer";

type HomeworkSection = "assignments" | "review" | "progress";
const homeworkSections: HomeworkSection[] = ["assignments", "review", "progress"];

export function HomeworkPanel({
  disabled,
  materials,
  profile,
  scheduledLessons,
  studentUsers,
}: {
  disabled: boolean;
  materials: LessonMaterial[];
  profile: MeProfile | null;
  scheduledLessons: ScheduledLesson[];
  studentUsers: AdminUserProfile[];
}) {
  const { t } = useAppTranslation();
  const canManage = profile?.roles.some((role) => role === "TEACHER" || role === "ADMIN") ?? false;
  const [selectedMaterialId, setSelectedMaterialId] = useState("");
  const [selectedLessonId, setSelectedLessonId] = useState("");
  const [selectedSubjects, setSelectedSubjects] = useState<string[]>([]);
  const [dueAt, setDueAt] = useState("");
  const [instructions, setInstructions] = useState("");
  const [studentSearch, setStudentSearch] = useState("");
  const [title, setTitle] = useState("");
  const [contentKind, setContentKind] = useState<"MATERIAL" | "VOCABULARY_PRACTICE">("MATERIAL");
  const [vocabularyMode, setVocabularyMode] = useState<VocabularyPracticeMode>("BALANCED");
  const [vocabularyWordLimit, setVocabularyWordLimit] = useState(10);
  const {
    answers,
    annotations,
    assignments,
    detail,
    draftSaveState,
    draftSaving,
    lastLoadedAt,
    loading,
    message,
    refreshAssignments,
    retryStudentDraftSave,
    saving,
    selectedAssignment,
    selectedAssignmentId,
    setDetail,
    setMessage,
    setSaving,
    setSelectedAssignmentId,
    setAnnotations,
    studentDetail,
    studentVocabularyDetail,
    studentHasUnsavedChanges,
    studentScore,
    submitStudentHomework,
    updateAnswer,
  } = useHomeworkAssignments({ canManage, profile });

  const [section, setSection] = useState<HomeworkSection>("assignments");
  const [sectionVersion, setSectionVersion] = useState(0);
  const [confirmingEmptySubmit, setConfirmingEmptySubmit] = useState(false);
  const reviewCount = useHomeworkReviewCount(canManage, profile?.subject);
  const attempt = useHomeworkAttemptSignals(!canManage && studentDetail ? studentDetail.assignment.id : null);

  function refreshSection() {
    setSectionVersion((current) => current + 1);
    void refreshAssignments();
  }

  function moveSectionFocus(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const count = homeworkSections.length;
    const next = homeworkSections[(homeworkSections.indexOf(section) + step + count) % count];
    setSection(next);
    event.currentTarget.querySelector<HTMLButtonElement>(`[data-section="${next}"]`)?.focus();
  }

  function requestStudentSubmit() {
    if (!studentDetail) return;
    const looksEmpty = homeworkLooksEmpty({
      activeSeconds: attempt.activeSeconds,
      annotations,
      answers,
      document: studentDetail.material.document,
      gameActiveSeconds: attempt.gameActiveSeconds,
      thresholdSeconds: attempt.gameThresholdSeconds,
    });
    if (looksEmpty) {
      setConfirmingEmptySubmit(true);
    } else {
      void submitStudentHomework();
    }
  }

  const assignableMaterials = materials.filter((material) => material.status !== "ARCHIVED");
  const lessonHomeworkOptions = scheduledLessons.filter((lesson) => Boolean(lesson.materialId));
  const filteredStudentUsers = useMemo(() => {
    const query = studentSearch.trim().toLocaleLowerCase();
    if (!query) {
      return studentUsers;
    }
    return studentUsers.filter((student) => studentSearchText(student).includes(query));
  }, [studentSearch, studentUsers]);

  useEffect(() => {
    if (!selectedMaterialId && assignableMaterials.some(material => !isLessonMaterial(material))) {
      setSelectedMaterialId(assignableMaterials.find(material => !isLessonMaterial(material))!.id);
    }
  }, [assignableMaterials, selectedMaterialId]);

  useEffect(() => {
    if (!selectedLessonId && lessonHomeworkOptions[0]) {
      setSelectedLessonId(lessonHomeworkOptions[0].id);
    }
  }, [lessonHomeworkOptions, selectedLessonId]);

  async function createStandaloneHomework() {
    if (!selectedMaterialId || selectedSubjects.length === 0) {
      setMessage(t("homework.messages.selectMaterialAndStudents"));
      return;
    }
    setSaving(true);
    try {
      const created = await createHomeworkAssignment({
        dueAt: localDateTimeToIso(dueAt),
        instructions: instructions.trim() || null,
        materialId: selectedMaterialId,
        studentSubjects: selectedSubjects,
        title: title.trim() || null,
      });
      await refreshAssignments();
      setSelectedAssignmentId(created.assignment.id);
      setDetail(created);
      setMessage(t("homework.messages.created"));
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : t("homework.messages.createFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function createFromLesson() {
    if (!selectedLessonId) {
      setMessage(t("homework.messages.selectLesson"));
      return;
    }
    setSaving(true);
    try {
      const created = await createHomeworkFromScheduledLesson(selectedLessonId, {
        dueAt: localDateTimeToIso(dueAt),
        instructions: instructions.trim() || null,
        title: title.trim() || null,
      });
      await refreshAssignments();
      setSelectedAssignmentId(created.assignment.id);
      setDetail(created);
      setMessage(t("homework.messages.createdFromLesson"));
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : t("homework.messages.createFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function createVocabularyHomework() {
    if (selectedSubjects.length === 0) {
      setMessage(t("homework.messages.selectStudents"));
      return;
    }
    setSaving(true);
    try {
      const created = await createVocabularyHomeworkAssignment({
        dueAt: localDateTimeToIso(dueAt),
        instructions: instructions.trim() || null,
        mode: vocabularyMode,
        completionPolicy: "MEANINGFUL_ACTIVITY",
        completionThresholds: {
          distinctEntries: 4,
          distinctGradedPrompts: 8,
          masteryPercent: 80,
          policyVersion: "vocabulary-homework-v1",
        },
        studentSubjects: selectedSubjects,
        title: title.trim() || t("homework.create.defaultVocabularyTitle"),
        wordLimit: vocabularyWordLimit,
      });
      await refreshAssignments();
      setSelectedAssignmentId(created.assignment.id);
      setDetail(created);
      setMessage(t("homework.messages.createdVocabulary"));
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : t("homework.messages.createFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function createVocabularyHomeworkFromPlan(
    preview: VocabularyPracticePreview,
    settings: VocabularyPracticeSettings,
  ) {
    const recipients = settings.ownerSubjects ?? selectedSubjects;
    if (recipients.length === 0) {
      setMessage(t("homework.messages.selectStudents"));
      return;
    }
    setSaving(true);
    try {
      const created = await createVocabularyHomeworkAssignment({
        dueAt: localDateTimeToIso(dueAt),
        instructions: instructions.trim() || null,
        mode: settings.mode,
        completionPolicy: settings.completionPolicy ?? "MEANINGFUL_ACTIVITY",
        completionThresholds: {
          distinctEntries: settings.completionThresholds?.distinctEntries ?? 4,
          distinctGradedPrompts: settings.completionThresholds?.distinctGradedPrompts ?? 8,
          masteryPercent: settings.completionThresholds?.masteryPercent ?? 80,
          policyVersion: settings.completionThresholds?.policyVersion ?? "vocabulary-homework-v1",
        },
        planId: preview.planId,
        planRevision: preview.revision,
        studentSubjects: recipients,
        title: title.trim() || t("homework.create.defaultVocabularyTitle"),
        wordLimit: settings.wordLimit,
      });
      await refreshAssignments();
      setSelectedAssignmentId(created.assignment.id);
      setDetail(created);
      setMessage(t("homework.messages.createdVocabulary"));
    } finally {
      setSaving(false);
    }
  }

  function toggleSubject(subject: string) {
    setSelectedSubjects((current) => (
      current.includes(subject)
        ? current.filter((item) => item !== subject)
        : [...current, subject]
    ));
  }

  function selectVisibleStudents() {
    setSelectedSubjects((current) => {
      const next = new Set(current);
      filteredStudentUsers.forEach((student) => next.add(student.subject));
      return Array.from(next);
    });
  }

  function clearVisibleStudents() {
    const visibleSubjects = new Set(filteredStudentUsers.map((student) => student.subject));
    setSelectedSubjects((current) => current.filter((subject) => !visibleSubjects.has(subject)));
  }

  function closeStudentAssignment() {
    if (
      studentHasUnsavedChanges
      && studentDetail?.submission.submittedAt
      && !window.confirm(t("homework.confirm.leaveUnsubmittedChanges"))
    ) {
      return;
    }
    setSelectedAssignmentId(null);
  }

  return (
    <section className="playsay-homework-panel rounded-[1.25rem] border border-border bg-white/80 p-4">
      {canManage || !selectedAssignmentId ? (
        <div className={`flex flex-wrap items-center gap-3 border-b border-border pb-4${canManage ? " justify-between" : " justify-end"}`}>
          {canManage ? (
            <div className="flex items-center gap-2">
              <BookOpenCheck className="h-5 w-5 text-primary" />
              <h2 className="text-lg font-extrabold">{t("homework.title")}</h2>
            </div>
          ) : null}
          <Button disabled={disabled || loading} onClick={refreshSection} type="button" variant="outline">
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {t("common.actions.refresh")}
          </Button>
        </div>
      ) : null}

      {canManage && profile ? (
        <div aria-label={t("homework.sections.aria")} className="playsay-homework-sections" onKeyDown={moveSectionFocus} role="tablist">
          {homeworkSections.map((item) => (
            <button
              aria-selected={section === item}
              className="playsay-homework-section-tab"
              data-section={item}
              key={item}
              onClick={() => setSection(item)}
              role="tab"
              tabIndex={section === item ? 0 : -1}
              type="button"
            >
              {t(`homework.sections.${item}`)}
              {item === "review" && reviewCount > 0 ? (
                <span aria-label={t("homework.reviewBadge", { count: reviewCount })} className="playsay-homework-count-badge">
                  {reviewCount}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}

      {!profile ? (
        <div className="mt-4 rounded-2xl border border-border bg-muted/70 p-4 text-sm font-semibold text-muted-foreground">
          {t("homework.loginRequired")}
        </div>
      ) : canManage && section === "review" ? (
        <div className="mx-auto mt-4 max-w-4xl" aria-label={t(`homework.sections.${section}`)} role="tabpanel">
          <HomeworkReviewQueue
            key={sectionVersion}
            onOpenAssignment={(assignmentId) => {
              setSelectedAssignmentId(assignmentId);
              setSection("assignments");
            }}
          />
        </div>
      ) : canManage && section === "progress" ? (
        <div className="mx-auto mt-4 max-w-4xl" aria-label={t(`homework.sections.${section}`)} role="tabpanel">
          <HomeworkProgressSection key={sectionVersion} />
        </div>
      ) : canManage ? (
        <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(18rem,24rem)_1fr]" aria-label={t(`homework.sections.${section}`)} role="tabpanel">
          <div className="grid gap-4">
            <HomeworkCreateForm
              assignableMaterials={assignableMaterials}
              contentKind={contentKind}
              disabled={disabled}
              dueAt={dueAt}
              filteredStudentUsers={filteredStudentUsers}
              instructions={instructions}
              lessonHomeworkOptions={lessonHomeworkOptions}
              onClearVisibleStudents={clearVisibleStudents}
              onCreateFromLesson={() => void createFromLesson()}
              onCreateStandaloneHomework={() => void createStandaloneHomework()}
              onCreateVocabularyHomework={() => void createVocabularyHomework()}
              onSelectVisibleStudents={selectVisibleStudents}
              onToggleSubject={toggleSubject}
              saving={saving}
              selectedLessonId={selectedLessonId}
              selectedMaterialId={selectedMaterialId}
              selectedSubjects={selectedSubjects}
              setDueAt={setDueAt}
              setContentKind={setContentKind}
              setInstructions={setInstructions}
              setSelectedLessonId={setSelectedLessonId}
              setSelectedMaterialId={setSelectedMaterialId}
              setStudentSearch={setStudentSearch}
              setTitle={setTitle}
              setVocabularyMode={setVocabularyMode}
              setVocabularyWordLimit={setVocabularyWordLimit}
              studentSearch={studentSearch}
              studentUsers={studentUsers}
              title={title}
              vocabularyMode={vocabularyMode}
              vocabularyWordLimit={vocabularyWordLimit}
              vocabularyComposer={selectedSubjects.length > 0 ? (
                <PersonalPracticeComposer
                  actionLabel={t("homework.create.assignVocabulary")}
                  delivery="HOMEWORK"
                  disabled={disabled || saving}
                  onPublish={createVocabularyHomeworkFromPlan}
                  owners={studentUsers
                    .filter((student) => selectedSubjects.includes(student.subject))
                    .map((student) => ({
                      name: student.displayName ?? student.username ?? student.subject,
                      subject: student.subject,
                      username: student.username,
                    }))}
                />
              ) : (
                <p className="rounded-xl border border-dashed border-border p-3 text-sm font-bold text-muted-foreground">
                  {t("homework.messages.selectStudents")}
                </p>
              )}
            />

            {message ? (
              <div aria-live="polite" className="playsay-homework-inline-message">
                {message}
              </div>
            ) : null}

            <HomeworkAssignmentList
              assignments={assignments}
              canManage={canManage}
              onSelectAssignment={setSelectedAssignmentId}
              selectedAssignmentId={selectedAssignmentId}
            />
          </div>

          <div className="min-w-0">
            <TeacherHomeworkDetail assignment={selectedAssignment} detail={detail} lastLoadedAt={lastLoadedAt} onDetailChange={setDetail} />
          </div>
        </div>
      ) : selectedAssignmentId ? (
        <div className="mt-3">
          {message ? (
            <div aria-live="assertive" className="playsay-homework-inline-message mb-3">
              {message}
            </div>
          ) : null}
          {loading && !studentDetail && !studentVocabularyDetail ? (
            <div className="flex min-h-48 items-center justify-center text-muted-foreground">
              <Loader2 className="h-6 w-6 animate-spin" />
            </div>
          ) : studentVocabularyDetail ? (
            <StudentVocabularyHomeworkView detail={studentVocabularyDetail} onBack={closeStudentAssignment} />
          ) : studentDetail ? (
            <StudentHomeworkDetailView
              answers={answers}
              annotations={annotations}
              detail={studentDetail}
              disabled={disabled || saving}
              draftSaveState={draftSaveState}
              draftSaving={draftSaving}
              hasUnsavedChanges={studentHasUnsavedChanges}
              onAnswerChange={updateAnswer}
              onAnnotationsChange={setAnnotations}
              onBack={closeStudentAssignment}
              onRetryDraftSave={retryStudentDraftSave}
              onSubmit={requestStudentSubmit}
              saving={saving}
              score={studentScore}
            />
          ) : (
            <Button onClick={closeStudentAssignment} type="button" variant="outline">
              <ArrowLeft className="h-4 w-4" />
              {t("homework.actions.backToList")}
            </Button>
          )}
        </div>
      ) : (
        <div className="mx-auto mt-4 grid max-w-3xl gap-3">
          {message ? (
            <div aria-live="assertive" className="playsay-homework-inline-message">
              {message}
            </div>
          ) : null}
          <HomeworkAssignmentList
            assignments={assignments}
            canManage={false}
            onSelectAssignment={setSelectedAssignmentId}
            selectedAssignmentId={null}
          />
        </div>
      )}
      {confirmingEmptySubmit && studentDetail ? (
        <HomeworkEmptySubmitDialog
          kind={homeworkMaterialTraits(studentDetail.material.document).kind}
          onBack={() => setConfirmingEmptySubmit(false)}
          onSubmitAnyway={() => {
            setConfirmingEmptySubmit(false);
            void submitStudentHomework();
          }}
        />
      ) : null}
    </section>
  );
}
