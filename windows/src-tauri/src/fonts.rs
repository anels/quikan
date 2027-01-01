//! The installed font families, for the font pickers.

#[derive(Debug, serde::Serialize)]
pub(crate) struct Font {
    name: String,
    monospaced: bool,
}

#[tauri::command]
pub(crate) async fn list_fonts() -> Result<Vec<Font>, String> {
    let mut fonts = installed().map_err(|error| error.to_string())?;
    fonts.sort_by_key(|font| font.name.to_lowercase());
    Ok(fonts)
}

/// DirectWrite, as the web view has it: the names match what its CSS looks up.
#[cfg(windows)]
fn installed() -> windows::core::Result<Vec<Font>> {
    use windows::core::{w, Interface};
    use windows::Win32::Graphics::DirectWrite::*;

    // SAFETY: DirectWrite calls on objects it returned, with buffers of the size it asked for.
    unsafe {
        let factory: IDWriteFactory = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?;
        let mut collection = None;
        // `true` looks for fonts installed since the app started.
        factory.GetSystemFontCollection(&mut collection, true)?;
        let Some(collection) = collection else {
            return Ok(Vec::new());
        };
        // A damaged font file is left out, and the others still listed.
        let family = |index| -> windows::core::Result<Font> {
            let family = collection.GetFontFamily(index)?;
            let names = family.GetFamilyNames()?;
            // The English name, which CSS finds in every display language.
            let (mut at, mut found) = (0, Default::default());
            names.FindLocaleName(w!("en-us"), &mut at, &mut found)?;
            if !found.as_bool() {
                at = 0;
            }
            let mut name = vec![0; names.GetStringLength(at)? as usize + 1];
            names.GetString(at, &mut name)?;
            name.pop();
            let face = family.GetFirstMatchingFont(
                DWRITE_FONT_WEIGHT_NORMAL,
                DWRITE_FONT_STRETCH_NORMAL,
                DWRITE_FONT_STYLE_NORMAL,
            )?;
            Ok(Font {
                name: String::from_utf16_lossy(&name),
                monospaced: face.cast::<IDWriteFont1>()?.IsMonospacedFont().as_bool(),
            })
        };
        Ok((0..collection.GetFontFamilyCount())
            .filter_map(|index| family(index).ok())
            .collect())
    }
}

#[cfg(not(windows))]
fn installed() -> Result<Vec<Font>, std::convert::Infallible> {
    Ok(Vec::new())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn lists_the_fonts_of_windows_and_knows_the_monospaced_ones() {
        let fonts = tauri::async_runtime::block_on(list_fonts()).unwrap();
        let mono = |name: &str| {
            let font = fonts.iter().find(|font| font.name == name);
            font.map(|font| font.monospaced)
        };
        assert!(fonts.is_sorted_by_key(|font| font.name.to_lowercase()));
        assert_eq!(mono("Consolas"), Some(true));
        assert_eq!(mono("Arial"), Some(false));
    }
}
