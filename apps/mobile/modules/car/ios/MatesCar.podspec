Pod::Spec.new do |s|
  s.name = 'MatesCar'
  s.version = '1.0.0'
  s.summary = 'The CarPlay screen a mate is talked to on'
  s.author = 'Casuro'
  s.homepage = 'https://github.com/casuro/mates'
  s.license = 'Apache-2.0'
  s.platforms = { :ios => '16.4' }
  s.source = { :git => '' }
  s.static_framework = true
  s.swift_version = '5.9'
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'CarPlay', 'AVFoundation'
  s.source_files = '**/*.{h,m,swift}'
end
