use std::ptr;

use serde_json::{Value, json};
use tauri::WebviewWindow;
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PRINT_COLOR_MODE_COLOR, COREWEBVIEW2_PRINT_COLOR_MODE_DEFAULT,
        COREWEBVIEW2_PRINT_COLOR_MODE_GRAYSCALE, COREWEBVIEW2_PRINT_DUPLEX_DEFAULT,
        COREWEBVIEW2_PRINT_DUPLEX_ONE_SIDED, COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_LONG_EDGE,
        COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_SHORT_EDGE, COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE,
        COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT, COREWEBVIEW2_PRINT_STATUS_PRINTER_UNAVAILABLE,
        COREWEBVIEW2_PRINT_STATUS_SUCCEEDED, ICoreWebView2, ICoreWebView2_2, ICoreWebView2_7,
        ICoreWebView2_16, ICoreWebView2Environment6, ICoreWebView2PrintSettings,
        ICoreWebView2PrintSettings2,
    },
    PrintCompletedHandler, PrintToPdfCompletedHandler,
};
use windows_core::{HSTRING, Interface};
use windows_sys::Win32::Graphics::Printing::{
    EnumPrintersW, GetDefaultPrinterW, PRINTER_ENUM_CONNECTIONS, PRINTER_ENUM_LOCAL,
    PRINTER_INFO_4W,
};

use crate::tr;

const MM_PER_INCH: f64 = 25.4;

unsafe fn pwstr_to_string(p: *const u16) -> Option<String> {
    if p.is_null() {
        return None;
    }
    let mut len = 0usize;
    unsafe {
        while *p.add(len) != 0 {
            len += 1;
        }
        let s = String::from_utf16_lossy(std::slice::from_raw_parts(p, len));
        if s.is_empty() { None } else { Some(s) }
    }
}

fn default_printer_name() -> Option<String> {
    let mut needed = 0u32;
    unsafe {
        GetDefaultPrinterW(ptr::null_mut(), &mut needed);
        if needed == 0 {
            return None;
        }
        let mut buf = vec![0u16; needed as usize];
        if GetDefaultPrinterW(buf.as_mut_ptr(), &mut needed) == 0 {
            return None;
        }
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let s = String::from_utf16_lossy(&buf[..end]);
        if s.is_empty() { None } else { Some(s) }
    }
}

pub fn list_printers() -> Value {
    let default = default_printer_name();
    let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
    let mut needed = 0u32;
    let mut returned = 0u32;

    unsafe {
        EnumPrintersW(flags, ptr::null(), 4, ptr::null_mut(), 0, &mut needed, &mut returned);
    }

    let mut printers: Vec<String> = Vec::new();
    if needed > 0 {
        // Align buffer to usize so PRINTER_INFO_4W reads are naturally aligned.
        let words = (needed as usize).div_ceil(std::mem::size_of::<usize>());
        let mut buf = vec![0usize; words];
        let ok = unsafe {
            EnumPrintersW(
                flags,
                ptr::null(),
                4,
                buf.as_mut_ptr() as *mut u8,
                (buf.len() * std::mem::size_of::<usize>()) as u32,
                &mut needed,
                &mut returned,
            )
        };
        if ok != 0 && returned > 0 {
            let base = buf.as_ptr() as *const PRINTER_INFO_4W;
            for i in 0..returned as usize {
                let info = unsafe { ptr::read_unaligned(base.add(i)) };
                if let Some(name) = unsafe { pwstr_to_string(info.pPrinterName) } {
                    if !printers.iter().any(|x| x.eq_ignore_ascii_case(&name)) {
                        printers.push(name);
                    }
                }
            }
        }
    }

    printers.sort_by_key(|s| s.to_lowercase());
    if let Some(ref def) = default {
        if let Some(pos) = printers.iter().position(|x| x.eq_ignore_ascii_case(def)) {
            let item = printers.remove(pos);
            printers.insert(0, item);
        } else {
            printers.insert(0, def.clone());
        }
    }

    json!({
        "printers": printers,
        "default": default,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct PrintParams {
    pub printer: Option<String>,
    pub landscape: bool,
    pub paper_width_mm: f64,
    pub paper_height_mm: f64,
    pub margin_top_mm: f64,
    pub margin_bottom_mm: f64,
    pub margin_left_mm: f64,
    pub margin_right_mm: f64,
    pub copies: i32,
    pub color_mode: String,
    pub duplex: String,
    pub page_ranges: String,
}

impl PrintParams {
    pub(crate) fn from_value(v: &Value) -> Self {
        let num = |k: &str, def: f64, lo: f64, hi: f64| -> f64 {
            v.get(k)
                .and_then(Value::as_f64)
                .filter(|x| x.is_finite())
                .unwrap_or(def)
                .clamp(lo, hi)
        };
        let printer = v
            .get("printer")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let landscape = v.get("orientation").and_then(Value::as_str) == Some("landscape");
        let copies = v
            .get("copies")
            .and_then(Value::as_i64)
            .unwrap_or(1)
            .clamp(1, 999) as i32;
        let color_mode = v
            .get("colorMode")
            .and_then(Value::as_str)
            .unwrap_or("default")
            .to_owned();
        let duplex = v
            .get("duplex")
            .and_then(Value::as_str)
            .unwrap_or("default")
            .to_owned();
        let page_ranges = v
            .get("pageRanges")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_owned();

        Self {
            printer,
            landscape,
            paper_width_mm: num("paperWidthMm", 210.0, 50.0, 1000.0),
            paper_height_mm: num("paperHeightMm", 297.0, 50.0, 1500.0),
            margin_top_mm: num("marginTopMm", 15.0, 0.0, 80.0),
            margin_bottom_mm: num("marginBottomMm", 15.0, 0.0, 80.0),
            margin_left_mm: num("marginLeftMm", 12.0, 0.0, 80.0),
            margin_right_mm: num("marginRightMm", 12.0, 0.0, 80.0),
            copies,
            color_mode,
            duplex,
            page_ranges,
        }
    }
}

fn com_err(e: impl std::fmt::Display) -> String {
    format!("{}\n{e}", tr("印刷の設定に失敗しました。", "Failed to configure print settings."))
}

fn build_print_settings(
    webview: &ICoreWebView2,
    params: &PrintParams,
) -> Result<ICoreWebView2PrintSettings, String> {
    let wv2: ICoreWebView2_2 = webview.cast().map_err(com_err)?;
    let env = unsafe { wv2.Environment() }.map_err(com_err)?;
    let env6: ICoreWebView2Environment6 = env.cast().map_err(com_err)?;
    let settings = unsafe { env6.CreatePrintSettings() }.map_err(com_err)?;

    unsafe {
        settings
            .SetOrientation(if params.landscape {
                COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE
            } else {
                COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT
            })
            .map_err(com_err)?;
        settings
            .SetPageWidth(params.paper_width_mm / MM_PER_INCH)
            .map_err(com_err)?;
        settings
            .SetPageHeight(params.paper_height_mm / MM_PER_INCH)
            .map_err(com_err)?;
        settings
            .SetMarginTop(params.margin_top_mm / MM_PER_INCH)
            .map_err(com_err)?;
        settings
            .SetMarginBottom(params.margin_bottom_mm / MM_PER_INCH)
            .map_err(com_err)?;
        settings
            .SetMarginLeft(params.margin_left_mm / MM_PER_INCH)
            .map_err(com_err)?;
        settings
            .SetMarginRight(params.margin_right_mm / MM_PER_INCH)
            .map_err(com_err)?;
        settings.SetShouldPrintBackgrounds(true).map_err(com_err)?;
        settings
            .SetShouldPrintHeaderAndFooter(false)
            .map_err(com_err)?;
    }

    if let Ok(s2) = settings.cast::<ICoreWebView2PrintSettings2>() {
        unsafe {
            if let Some(ref p) = params.printer {
                s2.SetPrinterName(&HSTRING::from(p)).map_err(com_err)?;
            }
            s2.SetCopies(params.copies).map_err(com_err)?;
            let color = match params.color_mode.as_str() {
                "color" => COREWEBVIEW2_PRINT_COLOR_MODE_COLOR,
                "grayscale" => COREWEBVIEW2_PRINT_COLOR_MODE_GRAYSCALE,
                _ => COREWEBVIEW2_PRINT_COLOR_MODE_DEFAULT,
            };
            s2.SetColorMode(color).map_err(com_err)?;
            let duplex = match params.duplex.as_str() {
                "oneSided" => COREWEBVIEW2_PRINT_DUPLEX_ONE_SIDED,
                "longEdge" => COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_LONG_EDGE,
                "shortEdge" => COREWEBVIEW2_PRINT_DUPLEX_TWO_SIDED_SHORT_EDGE,
                _ => COREWEBVIEW2_PRINT_DUPLEX_DEFAULT,
            };
            s2.SetDuplex(duplex).map_err(com_err)?;
            if !params.page_ranges.is_empty() {
                s2.SetPageRanges(&HSTRING::from(&params.page_ranges))
                    .map_err(com_err)?;
            }
        }
    }

    Ok(settings)
}

pub async fn print_direct(window: WebviewWindow, opts: Value) -> Result<(), String> {
    let params = PrintParams::from_value(&opts);
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    let tx_wv = tx.clone();

    window
        .with_webview(move |wv| {
            let res = (|| -> Result<(), String> {
                let webview = unsafe { wv.controller().CoreWebView2() }.map_err(com_err)?;
                let wv16: ICoreWebView2_16 = webview.cast().map_err(|_| {
                    tr(
                        "この環境の WebView2 は直接印刷に対応していません。",
                        "WebView2 in this environment does not support direct printing.",
                    )
                    .to_string()
                })?;
                let settings = build_print_settings(&webview, &params)?;
                let tx_cb = tx_wv.clone();
                let handler = PrintCompletedHandler::create(Box::new(move |err, status| {
                    let out = match err {
                        Err(e) => Err(format!(
                            "{}\n{e}",
                            tr("印刷に失敗しました。", "Printing failed.")
                        )),
                        Ok(()) if status == COREWEBVIEW2_PRINT_STATUS_SUCCEEDED => Ok(()),
                        Ok(()) if status == COREWEBVIEW2_PRINT_STATUS_PRINTER_UNAVAILABLE => {
                            Err(tr(
                                "選んだプリンターが使用できません。電源や接続を確認してください。",
                                "The selected printer is unavailable. Check its power and connection.",
                            )
                            .into())
                        }
                        Ok(()) => Err(tr(
                            "印刷できませんでした。プリンターの設定やページ範囲を確認してください。",
                            "Could not print. Check the printer settings and page range.",
                        )
                        .into()),
                    };
                    let _ = tx_cb.send(out);
                    Ok(())
                }));
                unsafe { wv16.Print(&settings, &handler) }.map_err(com_err)
            })();
            if let Err(e) = res {
                let _ = tx_wv.send(Err(e));
            }
        })
        .map_err(|e| e.to_string())?;

    tauri::async_runtime::spawn_blocking(move || {
        rx.recv()
            .map_err(|_| tr("印刷が中断されました。", "Printing was interrupted.").to_string())?
    })
    .await
    .map_err(|e| e.to_string())?
}

pub async fn print_to_pdf(window: WebviewWindow, path: String, opts: Value) -> Result<(), String> {
    let params = PrintParams::from_value(&opts);
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    let tx_wv = tx.clone();

    window
        .with_webview(move |wv| {
            let res = (|| -> Result<(), String> {
                let webview = unsafe { wv.controller().CoreWebView2() }.map_err(com_err)?;
                let wv7: ICoreWebView2_7 = webview.cast().map_err(|_| {
                    tr(
                        "この環境の WebView2 は PDF 出力に対応していません。",
                        "WebView2 in this environment does not support PDF export.",
                    )
                    .to_string()
                })?;
                let settings = build_print_settings(&webview, &params)?;
                let tx_cb = tx_wv.clone();
                let handler = PrintToPdfCompletedHandler::create(Box::new(move |err, ok| {
                    let out = match err {
                        Err(e) => Err(format!(
                            "{}\n{e}",
                            tr("PDF の保存に失敗しました。", "Failed to save PDF.")
                        )),
                        Ok(()) if ok => Ok(()),
                        Ok(()) => Err(tr(
                            "PDF を保存できませんでした。保存先やファイルが開かれていないか確認してください。",
                            "Could not save the PDF. Check the destination path and that the file is not open.",
                        )
                        .into()),
                    };
                    let _ = tx_cb.send(out);
                    Ok(())
                }));
                unsafe { wv7.PrintToPdf(&HSTRING::from(&path), &settings, &handler) }
                    .map_err(com_err)
            })();
            if let Err(e) = res {
                let _ = tx_wv.send(Err(e));
            }
        })
        .map_err(|e| e.to_string())?;

    tauri::async_runtime::spawn_blocking(move || {
        rx.recv()
            .map_err(|_| tr("PDF 出力が中断されました。", "PDF export was interrupted.").to_string())?
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn print_params_defaults_and_clamping() {
        let p = PrintParams::from_value(&json!({}));
        assert_eq!(p.printer, None);
        assert!(!p.landscape);
        assert_eq!(p.paper_width_mm, 210.0);
        assert_eq!(p.paper_height_mm, 297.0);
        assert_eq!(p.margin_top_mm, 15.0);
        assert_eq!(p.margin_bottom_mm, 15.0);
        assert_eq!(p.margin_left_mm, 12.0);
        assert_eq!(p.margin_right_mm, 12.0);
        assert_eq!(p.copies, 1);
        assert_eq!(p.color_mode, "default");
        assert_eq!(p.duplex, "default");
        assert_eq!(p.page_ranges, "");

        let p2 = PrintParams::from_value(&json!({
            "printer": "  My Printer  ",
            "orientation": "landscape",
            "paperWidthMm": 297.0,
            "paperHeightMm": 420.0,
            "marginTopMm": -5.0,
            "marginBottomMm": 120.0,
            "marginLeftMm": 8.0,
            "marginRightMm": 8.0,
            "copies": 5000,
            "colorMode": "grayscale",
            "duplex": "longEdge",
            "pageRanges": " 1-3, 5 ",
        }));
        assert_eq!(p2.printer.as_deref(), Some("My Printer"));
        assert!(p2.landscape);
        assert_eq!(p2.paper_width_mm, 297.0);
        assert_eq!(p2.paper_height_mm, 420.0);
        assert_eq!(p2.margin_top_mm, 0.0);
        assert_eq!(p2.margin_bottom_mm, 80.0);
        assert_eq!(p2.margin_left_mm, 8.0);
        assert_eq!(p2.margin_right_mm, 8.0);
        assert_eq!(p2.copies, 999);
        assert_eq!(p2.color_mode, "grayscale");
        assert_eq!(p2.duplex, "longEdge");
        assert_eq!(p2.page_ranges, "1-3, 5");
    }

    #[test]
    fn list_printers_returns_expected_shape() {
        let res = list_printers();
        assert!(res["printers"].is_array());
        assert!(res["default"].is_string() || res["default"].is_null());
    }
}
