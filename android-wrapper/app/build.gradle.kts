plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.codeconnect.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.codeconnect.mobile.preview"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0-preview"
        buildConfigField("String", "CODECONNECT_URL", "\"https://codeconnect13.lovable.app/app.html\"")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    buildFeatures { buildConfig = true }
}
