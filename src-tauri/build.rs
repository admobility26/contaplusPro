fn main(){
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "vault_exists","vault_create","vault_unlock","vault_write","vault_lock",
                "vault_export","vault_restore","vault_save_backup","ai_list_models","ai_plan",
                "ai_interpret","ai_setup","ai_pull","ai_pull_status","ai_cancel_pull"
            ])
        )
    ).expect("No se pudo preparar el paquete Tauri");
}
