plugins { id("com.android.application"); id("org.jetbrains.kotlin.android") }

// Le site et le modèle de voix sont repris du dossier public/ : une seule source pour les deux versions.
val copierSite by tasks.registering(Sync::class) {
    from("../../public") { exclude("modeles/**", "telecharger/**", "ecouteur.js", "moteur.js", "manifest.webmanifest"); into("site") }
    from("../../public/modeles/voix.onnx")
    into(layout.buildDirectory.dir("actifs"))
}

android {
    namespace = "fr.adeuxmains"
    compileSdk = 36
    defaultConfig { applicationId = "fr.adeuxmains"; minSdk = 33; targetSdk = 36; versionCode = 5; versionName = "0.5"; ndk { abiFilters += "arm64-v8a" } }
    signingConfigs { create("essai") { storeFile = file("../cle-essai.jks"); storePassword = "adeuxmains"; keyAlias = "essai"; keyPassword = "adeuxmains" } }
    buildTypes { release { isMinifyEnabled = false; signingConfig = signingConfigs["essai"] } }
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("actifs"))
    androidResources { noCompress += listOf("onnx", "mp4") }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    testOptions { unitTests { isIncludeAndroidResources = true; all { it.systemProperty("robolectric.dependency.repo.url", "https://maven-central.storage-download.googleapis.com/maven2"); it.maxHeapSize = "2g" } } }
    lint { checkReleaseBuilds = false }
}
kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }
tasks.named("preBuild") { dependsOn(copierSite) }

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.22.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.15.1")
    testImplementation("com.microsoft.onnxruntime:onnxruntime:1.22.0")
}
configurations.matching { it.name.endsWith("UnitTestRuntimeClasspath") }.configureEach { exclude(group = "com.microsoft.onnxruntime", module = "onnxruntime-android") }
