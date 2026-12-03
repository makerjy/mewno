use std::{
    ffi::{c_char, CStr, CString},
    sync::Mutex,
};
static CLICKS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());
#[no_mangle]
pub unsafe extern "C" fn mewno_notification_clicked(id: *const c_char, kind: *const c_char) {
    if !id.is_null() && !kind.is_null() {
        CLICKS.lock().unwrap().push((
            CStr::from_ptr(id).to_string_lossy().into_owned(),
            CStr::from_ptr(kind).to_string_lossy().into_owned(),
        ));
    }
}
#[cfg(target_os = "macos")]
extern "C" {
    fn mewno_notifications_init();
    fn mewno_authorize();
    fn mewno_permission() -> i32;
    fn mewno_cancel(id: *const c_char);
    fn mewno_notify(
        id: *const c_char,
        kind: *const c_char,
        title: *const c_char,
        body: *const c_char,
        delay: f64,
    );
}
pub fn init() {
    #[cfg(all(target_os = "macos", not(test)))]
    unsafe {
        mewno_notifications_init()
    }
}
#[tauri::command]
pub fn notification_clicks() -> Vec<(String, String)> {
    std::mem::take(&mut *CLICKS.lock().unwrap())
}
#[tauri::command]
pub async fn notification_permission(request: bool) -> i32 {
    #[cfg(target_os = "macos")]
    unsafe {
        if request {
            mewno_authorize()
        }
        return mewno_permission();
    }
    #[allow(unreachable_code)]
    -1
}
pub fn cancel(id: &str) {
    #[cfg(all(target_os = "macos", not(test)))]
    unsafe {
        if let Ok(id) = CString::new(id) {
            mewno_cancel(id.as_ptr())
        }
    }
}
pub fn send(id: &str, kind: &str, title: &str, body: &str, delay: f64) {
    #[cfg(all(target_os = "macos", not(test)))]
    unsafe {
        let args = [id, kind, title, body].map(|s| CString::new(s.replace('\0', " ")).unwrap());
        mewno_notify(
            args[0].as_ptr(),
            args[1].as_ptr(),
            args[2].as_ptr(),
            args[3].as_ptr(),
            delay,
        )
    }
}
