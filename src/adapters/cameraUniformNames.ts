/** Uniform names each backend binds the camera to. Shared so WebGPU, WebGL2 and Three.js accept the same spellings. */
export const CAMERA_POS_NAMES = ["u_camera_pos", "camera_pos", "u_cam_pos", "cam_pos", "u_camPos", "u_cameraPos", "cameraPos"] as const
export const VIEW_MATRIX_NAMES = ["u_view_matrix", "view_matrix", "u_viewMatrix", "viewMatrix", "u_view", "view"] as const
export const PROJ_MATRIX_NAMES = ["u_proj_matrix", "proj_matrix", "u_projMatrix", "projMatrix", "u_proj", "proj", "u_projection", "projection"] as const
