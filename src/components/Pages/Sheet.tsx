import {
  Badge,
  CircularProgress,
  Fab,
  LinearProgress,
  TextField,
} from "@mui/material";
import { linearProgressClasses } from "@mui/material/LinearProgress";
import {
  type CellStyle,
  type InitConfig,
  type SheetData,
  Spreadsheet,
} from "@nmemonica/x-spreadsheet";
import {
  BlockedIcon,
  GearIcon,
  LinkExternalIcon,
  // RssIcon,
  SearchIcon,
} from "@primer/octicons-react";
import classNames from "classnames";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
// import "@nmemonica/x-spreadsheet/index.css";
import { useDispatch, useSelector } from "react-redux";

import { WebRTCProvider } from "../../context/webRTC";
import { buildMsgCSVError, validateCSVSheet } from "../../helper/csvHelper";
import { furiganaParse } from "../../helper/JapaneseText";
import { prettyHeaders } from "../../helper/jsonHelper";
import {
  dataProxyToSheet,
  getActiveSheet,
  searchInSheet,
  sheetAppendExtraRow,
  touchScreenCheck,
  validateInSheet,
  workbookSheetNames,
  xObjectToCsvText,
} from "../../helper/sheetHelper";
import {
  SyncDataFile,
  dataTransferAggregator,
  downloadFileHandler,
  parseCsvToSheet,
  parseSettingsAndProgress,
  parseWorkbook,
} from "../../helper/transferHelper";
import { appSettingsInitialized } from "../../slices/globalSlice";
import {
  getWorkbookFromIndexDB,
  setUserProgress,
  setUserSettings,
} from "../../slices/indexedDBSlice";
import { importWorkbook, saveSheet } from "../../slices/sheetSlice";
import type { AppDispatch, RootState } from "../../typings/slices";
import { DataSetActionMenu } from "../Dialog/DataSetActionMenu";
import { DataSetExport } from "../Dialog/DataSetExport";
import { DataSetImport } from "../Dialog/DataSetImport";
import { DataSetImportFile } from "../Dialog/DataSetImportFile";
import DialogMsg, { Warnings } from "../Dialog/DialogMsg";
import { WRTCSignalingQR } from "../Dialog/WRTCSignalingQR";
import { DataSetSharingActions } from "../Form/DataSetSharingActions";
import "../../css/Sheet.css";

const SheetNav = {
  location: "/sheet/",
  label: "Sheet",
};

const navBarHeight = 40;
const searchBarHeight = 38;
const warningBorderPx = 1;

/**
 * Row 0 contains headers
 * **NOTE:** modifies `sheet` cells height property
 */
function sheetSetRowZeroHeight(sheet: SheetData) {
  if (
    sheet.rows === undefined ||
    sheet.rows[0] === undefined ||
    defaultOp.row === undefined ||
    defaultOp.row.indexHeight === undefined
  ) {
    return sheet;
  }
  const DATA_HEADER_HEIGHT = defaultOp.row.indexHeight + 4;

  sheet.rows[0] = { ...sheet.rows[0], height: DATA_HEADER_HEIGHT };
  return sheet;
}
const defaultOp: InitConfig = {
  mode: "edit",
  view: {
    height: () =>
      document.documentElement.clientHeight -
      (navBarHeight + searchBarHeight + warningBorderPx),
    width: () => document.documentElement.clientWidth,
  },
  toolbar: {
    show: false,
  },
  bottombar: {
    height: 25,
  },

  row: {
    height: 30, //  25,
    indexHeight: 11,
  },
  col: {
    len: 6, //     26:Z
    width: 150,
    indexWidth: 35,
    minWidth: 60,
  },
} as const;

enum cellStyleNames {
  warn = "warn",
}

const cellStyles: Record<cellStyleNames, CellStyle> = {
  warn: {
    bgcolor: "#fa9696",
    border: {
      top: ["dashed", "#FF0000"],
      bottom: ["dashed", "#FF0000"],
      left: ["dashed", "#FF0000"],
      right: ["dashed", "#FF0000"],
    },
  },
};

export default function Sheet() {
  const dispatch = useDispatch<AppDispatch>();

  const containerRef = useRef<HTMLDivElement | null>(null);
  const wbRef = useRef<Spreadsheet | null>(null);
  const [workbookImported, setWorkbookImported] = useState<number>();

  const [resultBadge, setResultBadge] = useState(0);
  const prevResult = useRef<{ ri: number; ci: number; text: string }[]>([]);
  const resultIdx = useRef<number | null>(null);

  const [warnings, setWarnings] = useState<React.ReactElement[]>([]);
  const clearWarningsHandler = useCallback(() => setWarnings([]), []);

  const warningIdx = useRef<number>(undefined);
  const searchValue = useRef<string | null>(null);
  const resetSearchCB = useCallback(() => {
    prevResult.current = [];
    resultIdx.current = null;
    setResultBadge(0);
  }, []);

  const [isSaved, setIsSaved] = useState(true);
  const [hasError, setHasError] = useState<
    { ri: number; ci: number; name: string }[]
  >([]);
  const selectedCell = useRef<{ ri: number; ci: number }>({ ri: 0, ci: 0 });

  const { cookies } = useSelector(({ global }: RootState) => global);

  useEffect(() => {
    const gridEl = document.createElement("div");

    void dispatch(getWorkbookFromIndexDB())
      .unwrap()
      .then((sheetArr) => {
        // Preserve display sheet ordering
        const data = [
          workbookSheetNames.phrases.prettyName,
          workbookSheetNames.vocabulary.prettyName,
          workbookSheetNames.kanji.prettyName,
        ].reduce<SheetData[]>((acc, name) => {
          const s = sheetArr.find(
            (s) => s.name.toLowerCase() === name.toLowerCase()
          );
          if (s !== undefined) {
            //@ts-expect-error nmemonica/x-spreadsheet todo
            s.styles = cellStyles;
            sheetSetRowZeroHeight(s);
            sheetAppendExtraRow(s);
            acc = [...acc, s];
          }
          return acc;
        }, []);

        const grid = new Spreadsheet(gridEl, defaultOp).loadData(data);

        // console.log(grid.bottombar.activeEl.el.innerHTML);

        grid.freeze(0, 1, 0).freeze(1, 1, 0).freeze(2, 1, 0).reRender();

        // replace typed '\n' with newline inside cell
        grid.on("cell-edited-done", (text, ri, ci) => {
          let errorStyle: cellStyleNames | undefined = undefined;
          const cell = grid.sheet.data.getCell(ri, ci);

          // characters to replace with \n
          //    literal '\n'
          //    two or more japanese spaces
          //    two or more english spaces
          const replacedText = text.replace(/\\n|\u3000{2,}|[ ]{2,}/g, "\n");
          grid.sheet.data.setSelectedCellText(replacedText, "finished");

          const activeSheetName = getActiveSheet(grid);

          // FIXME: can't access row directly...
          const header = grid.sheet.data.rows._[0].cells[ci]?.text;
          if (header === undefined) {
            return;
          }

          errorStyle =
            errorStyle ??
            validateFuriganaParse(
              activeSheetName,
              header,
              replacedText,
              cellStyleNames.warn
            );

          errorStyle =
            errorStyle ??
            validateKanjiOneChar(
              activeSheetName,
              header,
              replacedText,
              cellStyleNames.warn
            );

          const thisError =
            errorStyle !== undefined
              ? [{ ri, ci, name: activeSheetName }]
              : [
                  /** no error found */
                ];
          setHasError((prev) => [
            ...prev.filter(
              (e) => !(e.ri === ri && e.ci === ci && e.name === activeSheetName)
            ),
            ...thisError,
          ]);

          //@ts-expect-error nmemonica/x-spreadsheet todo
          cell.style = errorStyle;
        });

        // store the coordinates
        grid.on("cell-selected", (_cell, ri, ci) => {
          selectedCell.current = { ri, ci };
        });

        // validate input
        grid.on("change", (sheet: SheetData) => {
          let errorStyle: cellStyleNames | undefined = undefined;
          const { ri, ci } = selectedCell.current;

          let cell = undefined;
          if (
            sheet.rows !== undefined &&
            sheet.rows[ri] !== undefined &&
            sheet.rows[ri].cells[ci] !== undefined
          ) {
            cell = sheet.rows[ri].cells[ci];
          }

          if (cell !== undefined) {
            // some cell input change event
            // validate cell
            const { text } = cell;
            if (text !== undefined) {
              const invalid = validateCSVSheet(text);

              if (invalid.size > 0) {
                errorStyle = cellStyleNames.warn;
              }
            }

            const thisError =
              errorStyle !== undefined
                ? [{ ri, ci, name: sheet.name }]
                : [
                    /** no error found */
                  ];
            setHasError((prev) => [
              ...prev.filter(
                (e) => !(e.ri === ri && e.ci === ci && e.name === sheet.name)
              ),
              ...thisError,
            ]);

            // TODO: implement like grid.sheet.data.addStyle()
            //@ts-expect-error nmemonica/x-spreadsheet todo
            cell.style = errorStyle;
          } else {
            // some non cell input change event
            // validate whole sheet

            const { name } = sheet;
            const invalid = validateInSheet(sheet, validateCSVSheet);
            setHasError((prev) => [
              ...prev.filter((e) => e.name !== name),
              ...invalid.map(({ ri, ci }) => ({ ri, ci, name })),
            ]);
          }

          setIsSaved(false);
          resetSearchCB();
          grid.reRender();
        });

        // reset search when switching sheet
        grid.bottombar?.menuEl.on("click", resetSearchCB);

        // TODO: x-spreadsheet grid.setMaxCols()
        // grid.setMaxCols(0, sheet1Cols);
        // grid.setMaxCols(1, sheet2Cols);
        // grid.setMaxCols(2, sheet3Cols);

        wbRef.current = grid;
      });

    containerRef.current?.appendChild(gridEl);

    const sheetDoneLoadingCB = () => {
      if (
        containerRef.current?.children &&
        containerRef.current?.children.length >= 2 &&
        containerRef.current?.children[1].children?.length > 0 &&
        containerRef.current.firstChild
      ) {
        containerRef.current.removeChild(containerRef.current.firstChild);
      }

      observer.disconnect();
    };

    const observer = new MutationObserver(sheetDoneLoadingCB);

    observer.observe(gridEl, {
      attributes: false,
      childList: true,
      subtree: false,
    });

    const c = containerRef.current;

    return () => {
      // cleanup
      if (c !== null && c.contains(gridEl)) {
        c?.removeChild(gridEl);
      }
    };
  }, [dispatch, resetSearchCB, workbookImported]);

  /**
   * Save workbook to app
   */
  const saveSheetHandlerCB = useCallback(() => {
    if (wbRef.current === null) {
      throw new Error("Expected workbook");
    }

    const activeSheetName = getActiveSheet(wbRef.current);
    const workbook = wbRef.current.exportValues();

    // validation
    xObjectToCsvText(workbook)
      .then((result) =>
        Promise.all(result.map(({ text, name }) => parseCsvToSheet(text, name)))
      )
      .then(() =>
        dispatch(
          saveSheet({
            activeSheetName,
            workbook,
          })
        )
      )
      .then(() => setIsSaved(true))
      .catch((exception) => {
        let key = `${activeSheetName}-parse`;
        let msg = `Failed to parse (${activeSheetName})`;

        if (exception instanceof Error && "cause" in exception) {
          ({ key, msg } = buildMsgCSVError(activeSheetName, exception));
        }

        setWarnings((prev) => [...prev, <span key={key}>{msg}</span>]);
      });
  }, [dispatch]);

  /**
   * Imports workbook, settings, and progress to app
   */
  const importDataHandlerCB = useCallback(
    async (fileObj: SyncDataFile[]) => {
      const {
        settings,
        progress,
        errors: metaErrors,
      } = parseSettingsAndProgress(fileObj);
      const { workbook: dataObj, errors: dataErrors } =
        await parseWorkbook(fileObj);
      const workbook = dataObj.length === 0 ? undefined : dataObj;

      let errors = [...metaErrors, ...dataErrors];

      if (errors.length > 0) {
        // provide errors to other displayed component
        return Promise.resolve(errors);
      }

      let importCompleteP: Promise<unknown>[] = [];
      if (settings && Object.keys(settings).length > 0) {
        // write to device's local storage
        void dispatch(setUserSettings(settings));

        // initialize app setttings from local storage
        const settingsP = dispatch(appSettingsInitialized());

        importCompleteP = [...importCompleteP, settingsP];
      }
      if (progress !== undefined && Object.keys(progress).length > 0) {
        // write to device's local storage
        const progressP = dispatch(setUserProgress(progress)).unwrap();

        importCompleteP = [...importCompleteP, progressP];
      }
      if (workbook && workbook.length > 0) {
        const workbookP = dispatch(importWorkbook(workbook))
          .unwrap()
          .then(() => {
            // reload workbook (update useEffect)
            setWorkbookImported(Date.now());
          });

        importCompleteP = [...importCompleteP, workbookP];
      }

      return Promise.all(importCompleteP).then(() =>
        Promise.resolve(undefined)
      );
    },
    [dispatch]
  );

  /**
   * Export workbook, settings, and progress to file system
   */
  const exportToFileHandlerCB = useCallback(() => {
    void dataTransferAggregator(dispatch)
      .then(downloadFileHandler)
      .then((result) => {
        if (Array.isArray(result)) {
          result.forEach((exception) => {
            const { key, msg } = exception.cause;
            setWarnings((prev) => [...prev, <span key={key}>{msg}</span>]);
          });
        }
      });
  }, [dispatch]);

  const doSearchCB = useCallback(() => {
    const search = searchValue.current;
    const workbook = wbRef.current;
    if (search === null || workbook === null || search.trim() === "") return;

    if (resultIdx.current === null) {
      const activeSheetName = getActiveSheet(workbook);
      const [activeSheetData] = workbook.datas
        .filter((d) => d.name === activeSheetName)
        .map(dataProxyToSheet);
      if (activeSheetData === undefined || !activeSheetData.rows) {
        return;
      }

      const result = searchInSheet(activeSheetData, search);

      prevResult.current = result;
      setResultBadge(result.length);
      if (result.length > 0) {
        setTimeout(() => {
          if (resultIdx.current !== null) {
            setResultBadge(resultIdx.current + 1);
          }
        }, 1500);
      }
    }

    const result = prevResult.current;
    if (result.length === 0) {
      // no results
      setResultBadge(-1);
      return;
    }
    if (resultIdx.current === null) {
      resultIdx.current = 0;
    } else {
      resultIdx.current = (resultIdx.current + 1) % result.length;
      setResultBadge(resultIdx.current + 1);
    }

    const { ri } = result[resultIdx.current];

    // first row is frozen for headers
    workbook.focusOnCell(ri - 1, 0);
  }, []);

  const probablyMobile = useMemo(() => {
    const smallScreen = window.innerWidth < 1000 || window.innerHeight < 1000;
    const touch = touchScreenCheck();

    return touch && smallScreen;
  }, []);

  /** On mobile give a show-context-menu btn */
  const temporaryMobileContextMenuCB = useCallback(() => {
    // https://developer.mozilla.org/en-US/docs/Web/Events/Creating_and_triggering_events
    // const e = new Event("contextmenu")
    // document.querySelector('.x-spreadsheet-table').dispatchEvent(e)

    // TODO: show context-menu hack
    const menu = document.querySelector(".x-spreadsheet-contextmenu");
    const items = menu?.children;
    /**
     * Context Menu Items to display
     */
    const contextMenuItmToShow = (index: number) => {
      const items: { [key: number]: string } = {
        0: "Copy",
        2: "Paste",
        6: "InsertRow",
        7: "InsertColumn",
        9: "DeleteRow",
        10: "DeleteColumn",
        22: "ScrollToLastRow",
      };

      return items[index] !== undefined;
    };

    if (items) {
      Array.from(items).forEach((element, i) => {
        if (!contextMenuItmToShow(i)) {
          element.setAttribute("style", "display: none;");
        }
      });
    }

    const hiddenCss = "display: none;";
    const hidden = menu?.getAttribute("style")?.includes(hiddenCss);

    const css =
      hidden === true
        ? `display: block; right: ${1}px; bottom: ${1}px;`
        : hiddenCss;
    menu?.setAttribute("style", css);
  }, []);

  const [dataAction, setDataAction] = useState<
    | "menu"
    | "importSync"
    | "exportSync"
    | "importFile"
    | "signaling"
    | "import"
    | "export"
  >();
  const closeDataAction = useCallback(() => {
    setDataAction(undefined);
  }, []);
  const openDataActionMenuCB = useCallback(() => {
    setDataAction("menu");
  }, []);
  /** Cycle through validation failures */
  const validationFailedCB = useCallback(() => {
    const workbook = wbRef.current;

    if (workbook === null || hasError.length === 0) {
      return;
    }

    const index =
      warningIdx.current !== undefined && warningIdx.current < hasError.length
        ? warningIdx.current
        : 0;
    const errorCell = hasError[index];
    // first row is frozen for headers
    workbook.focusOn(errorCell.name, errorCell.ri - 1, errorCell.ci);

    warningIdx.current = (index + 1) % hasError.length;
  }, [hasError]);
  const openImportFileCB = useCallback(() => {
    setDataAction("importFile");
  }, []);
  const openSignalingCB = useCallback(() => {
    setDataAction("signaling");
  }, []);

  return (
    <>
      <div
        className={classNames({
          "sheet main-panel": true,
          "sheet-no-save-state": !isSaved,
        })}
      >
        <DataSetActionMenu
          visible={dataAction === "menu"}
          close={closeDataAction}
          saveChanges={saveSheetHandlerCB}
          importFromFile={openImportFileCB}
          exportToFile={exportToFileHandlerCB}
          signaling={openSignalingCB}
        />
        <DataSetImportFile
          visible={dataAction === "importFile"}
          close={closeDataAction}
          importHandler={importDataHandlerCB}
        />

        {dataAction === "signaling" && (
          <WebRTCProvider>
            {/* <WRTCSignalingText close={closeDataAction} /> */}
            <WRTCSignalingQR close={closeDataAction} />
            <DataSetSharingActions>
              <DataSetExport action="export" close={closeDataAction} />
              <DataSetImport
                action="import"
                close={closeDataAction}
                importHandler={importDataHandlerCB}
              />
            </DataSetSharingActions>
          </WebRTCProvider>
        )}
        <DialogMsg
          open={warnings.length > 0}
          onClose={clearWarningsHandler}
          ariaLabelledby="warning"
        >
          <div className="pb-2">
            <span>Could not continue</span>
          </div>
          <Warnings fileWarning={warnings} />
        </DialogMsg>
        <div className="sheet-settings-search d-flex flex-row justify-content-end px-3 w-100">
          <div className="pe-1">
            <Badge
              badgeContent={hasError.length}
              color={hasError.length > 0 ? "error" : "success"}
            >
              <Fab
                aria-label="DataSet Actions"
                aria-disabled={!cookies}
                variant="extended"
                size="small"
                color={hasError.length > 0 ? "warning" : undefined}
                disabled={!cookies}
                onClick={
                  hasError.length > 0
                    ? validationFailedCB
                    : openDataActionMenuCB
                }
                className="m-0 z-index-unset"
                tabIndex={3}
              >
                {hasError.length > 0 ? (
                  <BlockedIcon size="small" />
                ) : (
                  <GearIcon size="small" />
                )}
              </Fab>
            </Badge>
          </div>
          <div className="d-flex">
            <div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  doSearchCB();
                }}
              >
                <TextField
                  // error={userInputError}
                  size="small"
                  label="Search"
                  variant="outlined"
                  inputProps={{ tabIndex: 1 }}
                  onChange={(event) => {
                    const { value } = event.target;
                    resetSearchCB();
                    searchValue.current = value;
                  }}
                />
              </form>
            </div>
            <div className="ps-1">
              <Badge
                badgeContent={resultBadge < 0 ? "!" : resultBadge}
                color={resultBadge < 0 ? "error" : "success"}
              >
                <Fab
                  aria-label="Search sheet"
                  variant="extended"
                  size="small"
                  color="primary"
                  className="m-0 z-index-unset"
                  tabIndex={2}
                  onClick={doSearchCB}
                >
                  <SearchIcon size="small" />
                </Fab>
              </Badge>
            </div>
            {probablyMobile && (
              <div className="ps-1">
                <Fab
                  aria-label="Show context menu"
                  variant="extended"
                  size="small"
                  className="m-0 z-index-unset"
                  tabIndex={2}
                  onClick={temporaryMobileContextMenuCB}
                >
                  <LinkExternalIcon size="small" className="rotate-180" />
                </Fab>
              </div>
            )}
          </div>
        </div>
        <NotSavedWarningBorder isSaved={isSaved}>
          <div
            ref={containerRef}
            className={classNames({
              "sheet-container": true,
              "disabled-color": !cookies,
            })}
          >
            <div
              className="initializing d-flex justify-content-center"
              style={{
                paddingTop: `${document.documentElement.clientHeight / 2 - navBarHeight - searchBarHeight - 20 /**circular_prog h/2 */}px`,
              }}
            >
              <CircularProgress color="primary" />
            </div>
          </div>
        </NotSavedWarningBorder>
      </div>
    </>
  );
}

/**
 * Validate Kanji cell has only one character *the kanji*
 * @param activeSheetName
 * @param cellHeader
 * @param cellText
 * @param errorStyle style to be set on error
 */
function validateKanjiOneChar(
  activeSheetName: string,
  cellHeader: string,
  cellText: string,
  errorStyle: cellStyleNames
) {
  let hasError: cellStyleNames | undefined = undefined;

  if (
    activeSheetName === workbookSheetNames.kanji.prettyName &&
    prettyHeaders.kanji.includes(cellHeader) &&
    cellText.length > 1
  ) {
    hasError = errorStyle;
  }

  return hasError;
}

/**
 * Validate furigana parse for current cell text
 * @param activeSheetName
 * @param cellHeader
 * @param cellText
 * @param errorStyle style to be set on error
 */
function validateFuriganaParse(
  activeSheetName: string,
  cellHeader: string,
  cellText: string,
  errorStyle: cellStyleNames
) {
  let hasError: cellStyleNames | undefined = undefined;

  if (
    (activeSheetName === workbookSheetNames.phrases.prettyName ||
      activeSheetName === workbookSheetNames.vocabulary.prettyName) &&
    prettyHeaders.japanese.includes(cellHeader) &&
    cellText.includes("\n")
  ) {
    const [pronunciation, ortography] = cellText.split("\n");

    const result = furiganaParse(pronunciation, ortography);
    if (result instanceof Error) {
      hasError = errorStyle;
    }
  }

  return hasError;
}

/**
 * Display a warning border around `children`
 */
function NotSavedWarningBorder({
  children,
  isSaved,
}: {
  children: React.ReactNode;
  isSaved: boolean;
}) {
  return (
    <div className="position-relative">
      <HighlightBorder isSaved={isSaved} position="top" />
      <HighlightBorder isSaved={isSaved} position="left" />
      <HighlightBorder isSaved={isSaved} position="right" />
      <HighlightBorder isSaved={isSaved} position="bottom" />

      {children}
    </div>
  );
}

/**
 * Use mui LinearProgress as a border (4 orientations)
 */
function HighlightBorder({
  isSaved,
  position,
  thickness = 4,
}: {
  isSaved: boolean;
  position: "top" | "bottom" | "left" | "right";
  thickness?: number;
}) {
  let transform: string | undefined;
  switch (position) {
    case "bottom":
      // modify animation direction
      // modify y offset (move up)
      transform = "rotate(180deg) translateY(2px)";
      break;

    case "left":
      // modify animation direction
      transform = "rotate(180deg)";
      break;

    default:
      break;
  }

  const horizontal = position === "top" || position === "bottom";
  const vertical = !horizontal;

  return (
    <div
      className={classNames({
        "position-absolute z-index-1": true,
        "w-100": horizontal,
        "h-100": vertical,
        "bottom-0": position === "bottom",
        "end-0": position === "right",
        invisible: isSaved,
      })}
    >
      <LinearProgress
        variant="buffer"
        color="error"
        value={0}
        valueBuffer={0}
        sx={{
          height: horizontal ? thickness : "100%",
          width: vertical ? thickness : "100%",
          transform: transform,
          [`& .${linearProgressClasses.dashed}`]: horizontal
            ? {
                animationDuration: "8s",
              }
            : {
                animation:
                  "animation-sheet-no-save-vertical 8s infinite linear",
              },
        }}
      />
    </div>
  );
}

export { SheetNav };
