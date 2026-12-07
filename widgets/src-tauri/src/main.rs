// No console window behind the widgets in a release build.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    compass_widgets_lib::run()
}
