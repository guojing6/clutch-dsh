import { Button, Input, Switch } from '@deepseek-ai/dsh-client-ui-primitives';
import { useEffect, useRef, useState } from 'react';
import type { WorktreePathSettingsManager } from '../../contract/path-settings.js';
import type { WorktreeTranslate } from '../surface/types.js';
import { worktreeNotifications } from '../surface/notification-center.js';
import { formatWorktreeViewError } from '../view/worktree-error-copy.js';
import { toWorktreeViewError, type ReportId } from '../view/worktree-view-errors.js';
import styles from './settings.css';

interface Draft {
  readonly savedRoot: string;
  readonly draftRoot: string;
  readonly savedOrganize: boolean;
  readonly draftOrganize: boolean;
}

/** Global storage directory preference; applies to newly created Worktrees only. */
export function WorktreePathSettings({
  manager,
  t,
  pickDirectory,
}: {
  manager: Partial<WorktreePathSettingsManager>;
  t: WorktreeTranslate;
  pickDirectory?: () => Promise<string | null>;
}) {
  const [value, setValue] = useState<Draft>();
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();
  const alive = useRef(true);
  const busy = useRef(false);
  const generation = useRef(0);
  const reports = useRef<ReportId[]>([]);
  const context = 'Worktree · Storage directory';
  const resolveReports = () => {
    for (const reportId of reports.current.splice(0)) worktreeNotifications.resolve(reportId);
  };
  const reportFailure = (failure: unknown, active: boolean) => {
    const view = toWorktreeViewError(failure);
    const { reportId } = worktreeNotifications.reportError(view, {
      context,
      origin: active ? undefined : 'retired',
    });
    if (active) {
      reports.current.push(reportId);
      setError(formatWorktreeViewError(view, t));
    }
  };

  useEffect(() => {
    alive.current = true;
    const current = ++generation.current;
    let active = true;
    setError(undefined);
    setSaved(false);
    const read = manager.getWorktreePathSettings;
    if (!read) {
      setError(t('settings.worktreeRootLoadFailed'));
      return undefined;
    }
    void read().then(
      (settings) => {
        if (active && alive.current && current === generation.current) {
          resolveReports();
          const organize = settings.organizeByProject !== false;
          setValue({
            savedRoot: settings.worktreeRoot,
            draftRoot: settings.worktreeRoot,
            savedOrganize: organize,
            draftOrganize: organize,
          });
        }
      },
      (failure) => {
        if (!active || !alive.current || current !== generation.current) return;
        reportFailure(failure, true);
      },
    );
    return () => {
      active = false;
    };
    // The adapter is created once per Client fiber; locale changes do not
    // restart the persisted read.
  }, [manager]);

  useEffect(() => () => {
    alive.current = false;
    generation.current++;
    reports.current = [];
  }, []);

  const save = async (worktreeRoot: string, organizeByProject: boolean) => {
    if (!value || !manager.updateWorktreePathSettings || busy.current) return;
    busy.current = true;
    const current = generation.current;
    setPending(true);
    setSaved(false);
    setError(undefined);
    try {
      const next = await manager.updateWorktreePathSettings({
        worktreeRoot,
        organizeByProject,
        expectedWorktreeRoot: value.savedRoot,
        expectedOrganizeByProject: value.savedOrganize,
      });
      if (alive.current && current === generation.current) {
        resolveReports();
        setValue({
          savedRoot: next.worktreeRoot,
          draftRoot: next.worktreeRoot,
          savedOrganize: next.organizeByProject,
          draftOrganize: next.organizeByProject,
        });
        setSaved(true);
      }
    } catch (failure) {
      reportFailure(failure, alive.current && current === generation.current);
    } finally {
      if (current === generation.current) {
        busy.current = false;
        if (alive.current) setPending(false);
      }
    }
  };

  const browse = async () => {
    if (!value || !pickDirectory || busy.current) return;
    try {
      const picked = await pickDirectory();
      if (picked !== null && alive.current) {
        setValue((previous) => previous ? { ...previous, draftRoot: picked } : previous);
        setSaved(false);
        setError(undefined);
      }
    } catch (failure) {
      reportFailure(failure, alive.current);
    }
  };

  return (
    <section className={styles.toolSettings} data-worktree-path-settings>
      <div>
        <div className={styles.toolTitle}><h3>{t('settings.worktreeRoot')}</h3></div>
        <p>{t('settings.worktreeRootHint')}</p>
      </div>
      {value === undefined && error === undefined && (
        <p role="status">{t('settings.worktreeRootLoading')}</p>
      )}
      {value !== undefined && (
        <div className={styles.pathField}>
          <div className={styles.pathInputRow}>
            <Input
              className={styles.pathInput}
              aria-label={t('settings.worktreeRoot')}
              placeholder={t('settings.worktreeRootPlaceholder')}
              value={value.draftRoot}
              disabled={pending}
              onChange={(event) => {
                setValue({ ...value, draftRoot: event.currentTarget.value });
                setSaved(false);
                setError(undefined);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void save(value.draftRoot, value.draftOrganize);
                }
              }}
            />
            {pickDirectory && (
              <Button
                className={styles.pathBrowse}
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => { void browse(); }}
              >
                {t('settings.worktreeBrowse')}
              </Button>
            )}
          </div>
          <div className={styles.pathActions}>
            <Button
              size="sm"
              variant="primary"
              disabled={
                pending ||
                (value.draftRoot === value.savedRoot && value.draftOrganize === value.savedOrganize)
              }
              onClick={() => { void save(value.draftRoot, value.draftOrganize); }}
            >
              {t(pending ? 'settings.worktreeRootSaving' : 'settings.worktreeRootSave')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={pending || (value.savedRoot === '' && value.savedOrganize)}
              onClick={() => { void save('', true); }}
            >
              {t('settings.worktreeRootReset')}
            </Button>
          </div>
          <div className={styles.pathDivider} />
          <div className={styles.pathToggleRow}>
            <div>
              <div className={styles.toolTitle}>
                <h3>{t('settings.worktreeOrganizeByProject')}</h3>
              </div>
              <p>{t('settings.worktreeOrganizeByProjectHint')}</p>
            </div>
            <Switch
              label={t('settings.worktreeOrganizeByProject')}
              checked={value.draftOrganize}
              disabled={pending}
              onChange={(checked) => {
                setValue({ ...value, draftOrganize: checked });
                setSaved(false);
                setError(undefined);
                void save(value.draftRoot, checked);
              }}
            />
          </div>
        </div>
      )}
      {saved && <p role="status">{t('settings.worktreeRootSaved')}</p>}
      {error !== undefined && <p role="alert">{error}</p>}
    </section>
  );
}
